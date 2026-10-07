import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { PinoLogger } from "nestjs-pino";

import { AsaasApiError } from "../asaas/asaas-api.error";
import { AsaasClient } from "../asaas/asaas.client";
import type { AsaasBoletoLine, AsaasPixQr } from "../asaas/asaas.types";
import { ASAAS_PAID_STATUSES } from "../asaas/asaas.types";
import type { OneOffBody } from "../billing/billing.schemas";
import { addDays, todayIso, toReais } from "../billing/dates.util";
import { InvoicesRepository } from "../billing/invoices.repository";
import { mapAsaasError } from "../billing/map-asaas-error";
import { CustomersService } from "../customers/customers.service";
import type { Invoice } from "../db/schema";
import { SubscriptionsService } from "../subscriptions/subscriptions.service";
import { AsaasWebhookService } from "../webhooks/asaas-webhook.service";

/**
 * Abaixo disto não vale criar cobrança: o Asaas tem valor mínimo por cobrança
 * e a tarifa come o valor. R$ 5 é o que usamos em produção — CONFIRA o mínimo
 * da sua conta/forma de pagamento no Asaas.
 */
export const MIN_CHARGE_CENTS = 500;

/** Fatura de uso recusada no cartão vira link de pagamento com este prazo. */
const USAGE_FALLBACK_DUE_DAYS = 5;

export interface OneOffResult {
  boleto: AsaasBoletoLine | null;
  invoice: Invoice;
  pix: AsaasPixQr | null;
}

/**
 * Cobranças avulsas (`POST /v3/payments`), o "já paguei" e a cobrança em lote
 * de faturas de uso.
 *
 * Padrão de toda cobrança criada por você:
 *  1. cria a fatura LOCAL primeiro (PENDING);
 *  2. cria o payment no Asaas com `externalReference = invoice.id`;
 *  3. grava o `asaas_payment_id` na fatura (`attachPayment`);
 *  4. se já voltou paga (cartão), aplica pelo MESMO `applyPayment` do webhook.
 * Assim o webhook acha a fatura mesmo se chegar antes do passo 3.
 */
@Injectable()
export class PaymentsService {
  constructor(
    private readonly asaas: AsaasClient,
    private readonly invoices: InvoicesRepository,
    private readonly customers: CustomersService,
    private readonly subscriptions: SubscriptionsService,
    private readonly webhook: AsaasWebhookService,
    private readonly logger: PinoLogger
  ) {
    this.logger.setContext(PaymentsService.name);
  }

  async listInvoices(accountId: string): Promise<Invoice[]> {
    return await this.invoices.listByAccount(accountId);
  }

  async createOneOff(
    accountId: string,
    body: OneOffBody,
    remoteIp: string
  ): Promise<OneOffResult> {
    this.asaas.assertEnabled();
    if (body.amountCents < MIN_CHARGE_CENTS) {
      throw new BadRequestException({
        code: "AMOUNT_TOO_LOW",
        message: `Valor mínimo: ${MIN_CHARGE_CENTS} centavos.`,
      });
    }
    const customer = await this.customers.requireAsaasCustomer(accountId);

    // Cartão: novo (tokeniza agora) ou o salvo na assinatura.
    let cardToken: string | null = null;
    if (body.method === "CREDIT_CARD") {
      cardToken = body.card
        ? (await this.customers.tokenize(customer, body.card, remoteIp))
            .creditCardToken
        : await this.subscriptions.savedCardToken(accountId);
      if (!cardToken) {
        throw new ConflictException({
          code: "CARD_REQUIRED",
          message: "Informe um cartão ou pague por PIX/boleto.",
        });
      }
    }

    const today = todayIso();
    const dueDate =
      body.method === "CREDIT_CARD" ? today : addDays(today, body.dueInDays);
    const invoice = await this.invoices.create({
      accountId,
      description: body.description,
      dueDate,
      kind: "ONE_OFF",
      totalCents: body.amountCents,
    });

    let payment;
    try {
      payment = await this.asaas.createPayment({
        billingType: body.method,
        ...(cardToken ? { creditCardToken: cardToken, remoteIp } : {}),
        customer: customer.asaasCustomerId,
        description: body.description,
        dueDate,
        externalReference: invoice.id,
        value: toReais(body.amountCents),
      });
    } catch (error) {
      // A fatura não vira cobrança: cancela para não ficar "em aberto" na tela.
      await this.invoices.setLastError(invoice.id, (error as Error).message);
      await this.invoices.setStatus(invoice.id, "CANCELED");
      mapAsaasError(error);
    }
    const created = payment as NonNullable<typeof payment>;
    await this.invoices.attachPayment(invoice.id, created);

    let pix: AsaasPixQr | null = null;
    let boleto: AsaasBoletoLine | null = null;
    if (ASAAS_PAID_STATUSES.has(created.status)) {
      // Cartão aprovado na hora: mesmo caminho do webhook (que também vai
      // chegar, e será no-op graças ao markPaid condicional).
      await this.webhook.applyPayment("PAYMENT_CONFIRMED", created);
    } else if (body.method === "PIX") {
      pix = await this.fetchPix(invoice.id, created.id);
    } else if (body.method === "BOLETO") {
      boleto = await this.asaas.getBoletoLine(created.id).catch(() => null);
    }
    return {
      boleto,
      invoice: (await this.invoices.byId(invoice.id)) as Invoice,
      pix,
    };
  }

  /** QR do PIX de uma fatura em aberto (do cache, ou buscado no Asaas). */
  async invoicePix(accountId: string, invoiceId: string): Promise<AsaasPixQr> {
    const invoice = await this.invoices.byId(invoiceId);
    if (!invoice || invoice.accountId !== accountId) {
      throw new NotFoundException("Fatura não encontrada");
    }
    if (invoice.status !== "PENDING" && invoice.status !== "OVERDUE") {
      throw new ConflictException({
        code: "INVOICE_NOT_OPEN",
        message: "Esta fatura não está em aberto.",
      });
    }
    if (
      invoice.pixPayload &&
      invoice.pixQrBase64 &&
      (!invoice.pixExpiresAt || invoice.pixExpiresAt > new Date())
    ) {
      return {
        encodedImage: invoice.pixQrBase64,
        expirationDate: invoice.pixExpiresAt?.toISOString() ?? "",
        payload: invoice.pixPayload,
      };
    }
    if (!invoice.asaasPaymentId) {
      throw new ConflictException({
        code: "PIX_UNAVAILABLE",
        message: "Esta fatura ainda não tem cobrança no Asaas.",
      });
    }
    this.asaas.assertEnabled();
    try {
      const qr = await this.asaas.getPixQrCode(invoice.asaasPaymentId);
      await this.invoices.setPix(invoice.id, qr);
      return qr;
    } catch (error) {
      return mapAsaasError(error);
    }
  }

  /**
   * "Já paguei": relê no Asaas as faturas em aberto e as cobranças da
   * assinatura, e aplica o estado pelo `applyPayment`. É o conserto para
   * webhook perdido — o botão na tela e a reconciliação diária usam este.
   */
  async verify(accountId: string): Promise<{ applied: number }> {
    this.asaas.assertEnabled();
    let applied = 0;
    for (const invoice of await this.invoices.openWithPayment(accountId)) {
      try {
        const payment = await this.asaas.getPayment(
          invoice.asaasPaymentId as string
        );
        const event = this.webhook.eventFor(payment);
        if (event) {
          await this.webhook.applyPayment(event, payment);
          applied += 1;
        }
      } catch {
        // Uma cobrança que falhou na leitura não impede as outras.
      }
    }
    const sub = await this.subscriptions.get(accountId);
    if (sub?.asaasSubscriptionId) {
      try {
        // Pega também cobranças da assinatura cujo PAYMENT_CREATED se perdeu.
        const payments = await this.asaas.listPayments({
          subscription: sub.asaasSubscriptionId,
        });
        for (const payment of payments) {
          const event = this.webhook.eventFor(payment);
          if (event) {
            await this.webhook.applyPayment(event, payment);
            applied += 1;
          }
        }
      } catch {
        // Idem.
      }
    }
    return { applied };
  }

  // ── Faturas de uso (cobradas por job) ─────────────────────────────────

  /**
   * Fatura que o SEU sistema calcula (consumo do mês, excedente). Nasce
   * PENDING sem cobrança; o `ChargePendingScheduler` a cobra. Valor abaixo
   * do mínimo nasce PAGA e dispensada — registro de "nada a cobrar".
   */
  async createUsageInvoice(
    accountId: string,
    input: { amountCents: number; description: string }
  ): Promise<Invoice> {
    const invoice = await this.invoices.create({
      accountId,
      description: input.description,
      dueDate: todayIso(),
      kind: "USAGE",
      ...(input.amountCents < MIN_CHARGE_CENTS
        ? { metadata: { waived: true } }
        : {}),
      totalCents: input.amountCents,
    });
    if (input.amountCents < MIN_CHARGE_CENTS) {
      await this.invoices.markPaid(invoice.id, new Date());
    }
    return (await this.invoices.byId(invoice.id)) as Invoice;
  }

  /**
   * Cobra UMA fatura de uso (já reivindicada pelo job):
   * - cartão salvo → cobra hoje; aprovado → `applyPayment`;
   * - cartão RECUSADO (4xx) ou sem cartão → cobrança `UNDEFINED` com prazo,
   *   e o cliente paga por PIX/boleto no `invoiceUrl` (avise-o por e-mail);
   * - falha transitória ou de credencial → só `lastError`; o job tenta na
   *   próxima rodada (não cai para UNDEFINED: o problema não é o cartão).
   */
  async chargeUsageInvoice(invoice: Invoice): Promise<void> {
    const customer = await this.customers.get(invoice.accountId);
    if (!customer?.asaasCustomerId) {
      await this.invoices.setLastError(invoice.id, "Conta sem customer no Asaas");
      return;
    }
    const base = {
      customer: customer.asaasCustomerId,
      description: invoice.description,
      externalReference: invoice.id,
      value: toReais(invoice.totalCents),
    };
    const cardToken = await this.subscriptions.savedCardToken(invoice.accountId);
    let declined: string | null = null;

    if (cardToken) {
      try {
        const payment = await this.asaas.createPayment({
          ...base,
          billingType: "CREDIT_CARD",
          creditCardToken: cardToken,
          dueDate: todayIso(),
        });
        await this.invoices.attachPayment(invoice.id, payment);
        if (ASAAS_PAID_STATUSES.has(payment.status)) {
          await this.webhook.applyPayment("PAYMENT_CONFIRMED", payment);
        }
        return;
      } catch (error) {
        if (!(error instanceof AsaasApiError && error.isClientError)) {
          await this.invoices.setLastError(invoice.id, (error as Error).message);
          return;
        }
        declined = error.description;
      }
    }

    try {
      const payment = await this.asaas.createPayment({
        ...base,
        billingType: "UNDEFINED",
        dueDate: addDays(todayIso(), USAGE_FALLBACK_DUE_DAYS),
      });
      await this.invoices.attachPayment(invoice.id, payment);
      this.logger.info(
        {
          accountId: invoice.accountId,
          declined,
          invoiceId: invoice.id,
          invoiceUrl: payment.invoiceUrl,
        },
        "Fatura de uso enviada como link de pagamento (avise o cliente)"
      );
    } catch (error) {
      await this.invoices.setLastError(invoice.id, (error as Error).message);
    }
  }

  private async fetchPix(
    invoiceId: string,
    paymentId: string
  ): Promise<AsaasPixQr | null> {
    try {
      const qr = await this.asaas.getPixQrCode(paymentId);
      await this.invoices.setPix(invoiceId, qr);
      return qr;
    } catch {
      // O QR pode ser buscado depois em GET /invoices/:accountId/:id/pix.
      return null;
    }
  }
}
