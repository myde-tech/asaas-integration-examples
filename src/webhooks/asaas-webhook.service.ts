import { Injectable } from "@nestjs/common";
import { PinoLogger } from "nestjs-pino";

import type { AsaasPayment, AsaasWebhookPayload } from "../asaas/asaas.types";
import { ASAAS_PAID_STATUSES } from "../asaas/asaas.types";
import { isoDateToDate, periodEndFor } from "../billing/dates.util";
import { FulfillmentService } from "../billing/fulfillment.service";
import { InvoicesRepository } from "../billing/invoices.repository";
import type { Invoice, Subscription } from "../db/schema";
import { SubscriptionsRepository } from "../subscriptions/subscriptions.repository";
import { WebhookEventsRepository } from "./webhook-events.repository";
import type { WebhookOutcome } from "./webhook-events.repository";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** "Dinheiro entrou" tem mais de um nome no Asaas, e podem chegar os dois. */
const PAID_EVENTS = new Set([
  "PAYMENT_CONFIRMED",
  "PAYMENT_RECEIVED",
  "PAYMENT_RECEIVED_IN_CASH",
]);
const REFUND_EVENTS = new Set([
  "PAYMENT_CHARGEBACK_REQUESTED",
  "PAYMENT_REFUNDED",
]);

/**
 * O que o Asaas conta, virando ESTADO seu. É a ÚNICA porta de transição por
 * pagamento: o webhook, o "já paguei" (`verify`), a reconciliação diária e a
 * cobrança por cartão que confirma na hora passam todos por `applyPayment`.
 * Dois caminhos de transição divergem; um só não.
 *
 * Idempotência em TRÊS camadas:
 *  1. `webhook_events.asaas_event_id` UNIQUE — entrega repetida é descartada
 *     na entrada (`ingest`);
 *  2. `markPaid` só transiciona de PENDING/OVERDUE — `CONFIRMED` seguido de
 *     `RECEIVED` (eventos diferentes, ids diferentes) não paga duas vezes;
 *  3. o EFEITO tem claim próprio (`claimFulfillment`) — reprocessar um evento
 *     não entrega o produto de novo, e um efeito que falhou ainda pode rodar.
 *
 * ⚠️ Falha de processamento fica na LINHA do evento (`FAILED` + `error`) e o
 * controller responde 200 mesmo assim: o Asaas interrompe a fila depois de 15
 * falhas consecutivas, e fila interrompida é pagamento que não chega.
 *
 * ⚠️ Nada aqui chama a API do Asaas: o Asaas espera a resposta do webhook por
 * no máximo 10 s. Tudo o que precisamos vem no próprio `payment`.
 */
@Injectable()
export class AsaasWebhookService {
  constructor(
    private readonly events: WebhookEventsRepository,
    private readonly invoices: InvoicesRepository,
    private readonly subscriptions: SubscriptionsRepository,
    private readonly fulfillment: FulfillmentService,
    private readonly logger: PinoLogger
  ) {
    this.logger.setContext(AsaasWebhookService.name);
  }

  /** Grava o evento (idempotente) e o processa. Nunca lança. */
  async ingest(
    payload: AsaasWebhookPayload
  ): Promise<{ duplicate: boolean; outcome: WebhookOutcome | null }> {
    const event = payload.event ?? "UNKNOWN";
    const paymentId = payload.payment?.id ?? null;
    // O `id` do evento sempre vem; o fallback só existe para payload de teste.
    const eventId =
      payload.id ??
      `${event}:${paymentId ?? "none"}:${payload.payment?.status ?? ""}`;
    const rowId = await this.events.insertIfNew({
      asaasEventId: eventId,
      asaasPaymentId: paymentId,
      event,
      payload: payload as unknown as Record<string, unknown>,
    });
    if (!rowId) {
      return { duplicate: true, outcome: null };
    }
    return { duplicate: false, outcome: await this.run(rowId, payload) };
  }

  /** Reprocessa um evento gravado (é seguro reprocessar qualquer um). */
  async reprocess(eventRowId: string): Promise<WebhookOutcome | null> {
    const row = await this.events.byId(eventRowId);
    if (!row) {
      return null;
    }
    return await this.run(row.id, row.payload as AsaasWebhookPayload);
  }

  private async run(
    rowId: string,
    payload: AsaasWebhookPayload
  ): Promise<WebhookOutcome> {
    try {
      const { accountId, outcome } =
        payload.event && payload.payment?.id
          ? await this.applyPayment(payload.event, payload.payment)
          : { accountId: null, outcome: "SKIPPED" as const };
      await this.events.finish(rowId, outcome, { accountId });
      return outcome;
    } catch (error) {
      const message = (error as Error).message ?? String(error);
      this.logger.error(
        { error: message, event: payload.event, paymentId: payload.payment?.id },
        "Falha ao processar webhook do Asaas"
      );
      await this.events.finish(rowId, "FAILED", { error: message });
      return "FAILED";
    }
  }

  /**
   * Aplica o estado de uma cobrança, venha ela do webhook ou de uma leitura
   * direta (`verify`). Para leitura direta, derive o evento com `eventFor`.
   */
  async applyPayment(
    eventName: string,
    payment: AsaasPayment
  ): Promise<{ accountId: string | null; outcome: WebhookOutcome }> {
    const { accountId, invoice, subscription } = await this.resolve(payment);
    if (!accountId) {
      // Cobrança criada fora deste sistema (no painel, por outra integração).
      return { accountId: null, outcome: "SKIPPED" };
    }

    if (PAID_EVENTS.has(eventName)) {
      await this.applyPaid(accountId, invoice, subscription, payment);
      return { accountId, outcome: "PROCESSED" };
    }
    if (eventName === "PAYMENT_CREATED" || eventName === "PAYMENT_UPDATED") {
      if (!invoice && subscription && payment.subscription) {
        await this.invoices.upsertSubscriptionInvoice({
          accountId,
          description: `Assinatura ${subscription.planSlug}`,
          payment,
        });
        return { accountId, outcome: "PROCESSED" };
      }
      return { accountId, outcome: invoice ? "PROCESSED" : "SKIPPED" };
    }
    if (eventName === "PAYMENT_OVERDUE") {
      await this.applyOverdue(accountId, invoice, subscription, payment);
      return { accountId, outcome: "PROCESSED" };
    }
    if (eventName === "PAYMENT_DELETED") {
      if (invoice && invoice.status !== "PAID") {
        await this.invoices.setStatus(invoice.id, "CANCELED");
      }
      return { accountId, outcome: "PROCESSED" };
    }
    if (REFUND_EVENTS.has(eventName)) {
      if (invoice && invoice.status !== "REFUNDED") {
        await this.invoices.setStatus(invoice.id, "REFUNDED");
        if (invoice.kind === "ONE_OFF" && invoice.fulfilledAt) {
          await this.fulfillment.revoke(invoice);
        }
      }
      return { accountId, outcome: "PROCESSED" };
    }
    // PAYMENT_AWAITING_RISK_ANALYSIS, PAYMENT_BANK_SLIP_VIEWED, … — só registro.
    return { accountId, outcome: "SKIPPED" };
  }

  /** Nome de evento equivalente ao `status` de uma cobrança lida do Asaas. */
  eventFor(payment: AsaasPayment): string | null {
    if (ASAAS_PAID_STATUSES.has(payment.status)) {
      return "PAYMENT_CONFIRMED";
    }
    if (payment.status === "OVERDUE") {
      return "PAYMENT_OVERDUE";
    }
    if (payment.status === "REFUNDED") {
      return "PAYMENT_REFUNDED";
    }
    return null;
  }

  /**
   * Cobrança → (fatura, assinatura, conta). Ordem: `asaas_payment_id` (o caso
   * comum) → `externalReference` = id da fatura (o webhook pode chegar ANTES
   * de gravarmos o `asaas_payment_id` — a cobrança por cartão confirma dentro
   * do próprio POST) → `payment.subscription` (cobrança gerada pela assinatura,
   * que ainda não tem fatura local).
   */
  private async resolve(payment: AsaasPayment): Promise<{
    accountId: string | null;
    invoice: Invoice | undefined;
    subscription: Subscription | undefined;
  }> {
    let invoice = await this.invoices.byAsaasPaymentId(payment.id);
    const ref = payment.externalReference ?? null;
    if (!invoice && ref && UUID_RE.test(ref)) {
      invoice = await this.invoices.byId(ref);
    }
    const subscription = payment.subscription
      ? await this.subscriptions.byAsaasId(payment.subscription)
      : undefined;
    return {
      accountId: invoice?.accountId ?? subscription?.accountId ?? null,
      invoice,
      subscription,
    };
  }

  private async applyPaid(
    accountId: string,
    invoiceIn: Invoice | undefined,
    subscription: Subscription | undefined,
    payment: AsaasPayment
  ): Promise<void> {
    let invoice = invoiceIn;
    if (!invoice) {
      if (!(subscription && payment.subscription)) {
        return;
      }
      // O PAYMENT_CREATED se perdeu: a fatura nasce no pagamento.
      invoice = await this.invoices.upsertSubscriptionInvoice({
        accountId,
        description: `Assinatura ${subscription.planSlug}`,
        payment,
      });
    }
    const paidAt = payment.paymentDate
      ? isoDateToDate(payment.paymentDate)
      : new Date();
    const transitioned = await this.invoices.markPaid(invoice.id, paidAt);
    if (transitioned) {
      this.logger.info(
        { accountId, invoiceId: invoice.id, kind: invoice.kind },
        "Fatura paga"
      );
    }

    if (invoice.kind === "ONE_OFF") {
      if (await this.invoices.claimFulfillment(invoice.id)) {
        try {
          await this.fulfillment.fulfill(invoice);
        } catch (error) {
          // Devolve o claim: o reprocesso do evento tenta entregar de novo.
          await this.invoices.releaseFulfillment(invoice.id);
          throw error;
        }
      }
      return;
    }

    // SUBSCRIPTION ou USAGE: dívida paga mexe no status da assinatura.
    const sub =
      subscription ?? (await this.subscriptions.byAccount(accountId));
    if (!sub || sub.status === "CANCELED") {
      // CANCELED não volta por pagamento atrasado de um ciclo antigo.
      return;
    }
    if (invoice.kind === "SUBSCRIPTION") {
      await this.advancePeriod(sub, payment);
    }
    const settles =
      sub.status === "PAST_DUE" ||
      sub.status === "SUSPENDED" ||
      (invoice.kind === "SUBSCRIPTION" && sub.status === "TRIALING");
    // Só volta a ACTIVE se não sobrou OUTRA dívida vencida.
    if (settles && !(await this.invoices.hasOverdueDebt(accountId))) {
      await this.subscriptions.update(accountId, {
        dunningReminderSentAt: null,
        pastDueSince: null,
        status: "ACTIVE",
        suspendedAt: null,
      });
    }
  }

  /**
   * Mensalidade paga → período novo. O período só ANDA para frente: pagar
   * hoje a fatura de 2 meses atrás não pode recuar o período vigente.
   */
  private async advancePeriod(
    subscription: Subscription,
    payment: AsaasPayment
  ): Promise<void> {
    const periodStart = isoDateToDate(payment.dueDate);
    if (
      subscription.currentPeriodStart &&
      periodStart < subscription.currentPeriodStart
    ) {
      return;
    }
    const periodEnd = periodEndFor(payment.dueDate, subscription.cycle);
    await this.subscriptions.update(subscription.accountId, {
      currentPeriodEnd: isoDateToDate(periodEnd),
      currentPeriodStart: periodStart,
      // A próxima cobrança da assinatura vence no fim do período.
      nextDueDate: periodEnd,
    });
  }

  private async applyOverdue(
    accountId: string,
    invoice: Invoice | undefined,
    subscription: Subscription | undefined,
    payment: AsaasPayment
  ): Promise<void> {
    let target = invoice;
    if (!target && subscription && payment.subscription) {
      target = await this.invoices.upsertSubscriptionInvoice({
        accountId,
        description: `Assinatura ${subscription.planSlug}`,
        payment,
      });
    }
    if (!target) {
      return;
    }
    await this.invoices.markOverdue(target.id);
    // Avulsa vencida = o cliente desistiu da compra; não é inadimplência.
    if (target.kind === "ONE_OFF") {
      return;
    }
    const sub =
      subscription ?? (await this.subscriptions.byAccount(accountId));
    if (sub && (sub.status === "ACTIVE" || sub.status === "TRIALING")) {
      await this.subscriptions.update(accountId, {
        pastDueSince: isoDateToDate(payment.dueDate),
        status: "PAST_DUE",
      });
      this.logger.warn(
        { accountId, dueDate: payment.dueDate, kind: target.kind },
        "Conta em atraso"
      );
    }
  }
}
