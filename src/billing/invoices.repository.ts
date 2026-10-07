import { Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";

import type { AsaasPayment, AsaasPixQr } from "../asaas/asaas.types";
import { DRIZZLE_DB } from "../db/database.module";
import type { Db } from "../db/database.module";
import { invoices } from "../db/schema";
import type { Invoice, InvoiceStatus } from "../db/schema";
import { toCents } from "./dates.util";

/**
 * Acesso à tabela `invoices`. Os métodos que TRANSICIONAM (markPaid,
 * claimFulfillment, claimNextUncharged) são UPDATE condicional com RETURNING:
 * o próprio UPDATE é a trava — entre duas instâncias, só uma vê a linha
 * voltar. Sem advisory lock, sem flag em memória.
 */
@Injectable()
export class InvoicesRepository {
  constructor(@Inject(DRIZZLE_DB) private readonly db: Db) {}

  async create(input: {
    accountId: string;
    description: string;
    dueDate: string;
    kind: Invoice["kind"];
    metadata?: Record<string, unknown>;
    totalCents: number;
  }): Promise<Invoice> {
    const [row] = await this.db.insert(invoices).values(input).returning();
    if (!row) {
      throw new Error("Falha ao criar fatura");
    }
    return row;
  }

  async byId(id: string): Promise<Invoice | undefined> {
    return await this.db.query.invoices.findFirst({
      where: eq(invoices.id, id),
    });
  }

  async byAsaasPaymentId(paymentId: string): Promise<Invoice | undefined> {
    return await this.db.query.invoices.findFirst({
      where: eq(invoices.asaasPaymentId, paymentId),
    });
  }

  async listByAccount(accountId: string, limit = 50): Promise<Invoice[]> {
    return await this.db.query.invoices.findMany({
      limit,
      orderBy: desc(invoices.createdAt),
      where: eq(invoices.accountId, accountId),
    });
  }

  /** Liga a fatura à cobrança criada no Asaas. */
  async attachPayment(id: string, payment: AsaasPayment): Promise<void> {
    await this.db
      .update(invoices)
      .set({
        asaasPaymentId: payment.id,
        bankSlipUrl: payment.bankSlipUrl ?? null,
        billingType: payment.billingType,
        dueDate: payment.dueDate,
        invoiceUrl: payment.invoiceUrl ?? null,
        lastError: null,
      })
      .where(eq(invoices.id, id));
  }

  /**
   * Cobrança gerada PELA ASSINATURA (o Asaas cria uma por ciclo, sem você
   * pedir): a fatura local nasce aqui, na 1ª notícia que chegar dela
   * (`PAYMENT_CREATED`, ou direto o `CONFIRMED` se o CREATED se perdeu).
   * Upsert pelo `asaas_payment_id` — chamar duas vezes devolve a mesma linha.
   */
  async upsertSubscriptionInvoice(input: {
    accountId: string;
    description: string;
    payment: AsaasPayment;
  }): Promise<Invoice> {
    const { payment } = input;
    const [row] = await this.db
      .insert(invoices)
      .values({
        accountId: input.accountId,
        asaasPaymentId: payment.id,
        bankSlipUrl: payment.bankSlipUrl ?? null,
        billingType: payment.billingType,
        description: input.description,
        dueDate: payment.dueDate,
        invoiceUrl: payment.invoiceUrl ?? null,
        kind: "SUBSCRIPTION",
        totalCents: toCents(payment.value),
      })
      .onConflictDoUpdate({
        set: {
          dueDate: payment.dueDate,
          invoiceUrl: payment.invoiceUrl ?? null,
          totalCents: toCents(payment.value),
        },
        target: invoices.asaasPaymentId,
      })
      .returning();
    if (!row) {
      throw new Error("Falha ao gravar fatura da assinatura");
    }
    return row;
  }

  /**
   * PENDING/OVERDUE → PAID. `false` = já estava paga (ou cancelada): o 2º
   * evento de "pago" (`CONFIRMED` e depois `RECEIVED`) não faz nada.
   */
  async markPaid(id: string, paidAt: Date): Promise<boolean> {
    const [row] = await this.db
      .update(invoices)
      .set({ paidAt, status: "PAID" })
      .where(
        and(eq(invoices.id, id), inArray(invoices.status, ["PENDING", "OVERDUE"]))
      )
      .returning({ id: invoices.id });
    return Boolean(row);
  }

  async setStatus(id: string, status: InvoiceStatus): Promise<void> {
    await this.db.update(invoices).set({ status }).where(eq(invoices.id, id));
  }

  /** OVERDUE só sai de PENDING: não "desfaz" uma fatura paga. */
  async markOverdue(id: string): Promise<void> {
    await this.db
      .update(invoices)
      .set({ status: "OVERDUE" })
      .where(and(eq(invoices.id, id), eq(invoices.status, "PENDING")));
  }

  async setPix(id: string, qr: AsaasPixQr): Promise<void> {
    await this.db
      .update(invoices)
      .set({
        pixExpiresAt: qr.expirationDate ? new Date(qr.expirationDate) : null,
        pixPayload: qr.payload,
        pixQrBase64: qr.encodedImage,
      })
      .where(eq(invoices.id, id));
  }

  async setLastError(id: string, message: string): Promise<void> {
    await this.db
      .update(invoices)
      .set({ lastError: message })
      .where(eq(invoices.id, id));
  }

  /**
   * Ainda há DÍVIDA vencida (mensalidade ou fatura de uso)? Decide se
   * PAST_DUE/SUSPENDED pode voltar a ACTIVE. Avulsa vencida não conta: é
   * compra desistida, não dívida.
   */
  async hasOverdueDebt(accountId: string): Promise<boolean> {
    const row = await this.db.query.invoices.findFirst({
      columns: { id: true },
      where: and(
        eq(invoices.accountId, accountId),
        inArray(invoices.kind, ["SUBSCRIPTION", "USAGE"]),
        eq(invoices.status, "OVERDUE")
      ),
    });
    return Boolean(row);
  }

  /** Faturas em aberto que já têm cobrança no Asaas (para o "já paguei"). */
  async openWithPayment(accountId: string): Promise<Invoice[]> {
    return await this.db.query.invoices.findMany({
      where: and(
        eq(invoices.accountId, accountId),
        inArray(invoices.status, ["PENDING", "OVERDUE"]),
        isNotNull(invoices.asaasPaymentId)
      ),
    });
  }

  /**
   * Claim da ENTREGA: `true` só para quem marcou `fulfilled_at` agora. Separado
   * do `markPaid` de propósito — se a entrega falhar depois do PAID, o
   * reprocesso do evento ainda consegue entregar (o `markPaid` devolveria
   * `false` e, se a entrega dependesse dele, nunca mais rodaria).
   */
  async claimFulfillment(id: string): Promise<boolean> {
    const [row] = await this.db
      .update(invoices)
      .set({ fulfilledAt: new Date() })
      .where(
        and(
          eq(invoices.id, id),
          eq(invoices.status, "PAID"),
          isNull(invoices.fulfilledAt)
        )
      )
      .returning({ id: invoices.id });
    return Boolean(row);
  }

  /** Desfaz o claim quando a entrega falha, para o reprocesso tentar de novo. */
  async releaseFulfillment(id: string): Promise<void> {
    await this.db
      .update(invoices)
      .set({ fulfilledAt: null })
      .where(eq(invoices.id, id));
  }

  /**
   * Pega a próxima fatura USAGE pendente ainda sem cobrança no Asaas e conta a
   * tentativa NO PRÓPRIO claim. `FOR UPDATE SKIP LOCKED` faz duas instâncias
   * pegarem faturas diferentes em vez de esperar uma pela outra.
   */
  async claimNextUncharged(maxAttempts: number): Promise<Invoice | null> {
    const rows = await this.db.execute<{ id: string }>(sql`
      update invoices
         set attempts = attempts + 1
       where id = (
         select id from invoices
          where kind = 'USAGE'
            and status = 'PENDING'
            and asaas_payment_id is null
            and attempts < ${maxAttempts}
          order by created_at
          limit 1
          for update skip locked)
      returning id`);
    const id = (rows as unknown as { id: string }[])[0]?.id;
    return id ? ((await this.byId(id)) ?? null) : null;
  }
}
