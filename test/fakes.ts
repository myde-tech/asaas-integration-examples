import { randomUUID } from "node:crypto";

import { vi } from "vitest";

import type { AsaasPayment } from "../src/asaas/asaas.types";
import { toCents } from "../src/billing/dates.util";
import type { Invoice, Subscription, WebhookEvent } from "../src/db/schema";
import type { WebhookOutcome } from "../src/webhooks/webhook-events.repository";

/**
 * Repositórios em memória com a MESMA semântica de transição dos reais
 * (UPDATE condicional): é o que deixa testar idempotência sem banco.
 */

export const logger = {
  error: vi.fn(),
  info: vi.fn(),
  setContext: vi.fn(),
  warn: vi.fn(),
};

export const makeInvoice = (patch: Partial<Invoice> = {}): Invoice => ({
  accountId: "acc_1",
  asaasPaymentId: null,
  attempts: 0,
  bankSlipUrl: null,
  billingType: null,
  createdAt: new Date(),
  description: "Fatura",
  dueDate: "2026-10-10",
  fulfilledAt: null,
  id: randomUUID(),
  invoiceUrl: null,
  kind: "ONE_OFF",
  lastError: null,
  metadata: null,
  paidAt: null,
  pixExpiresAt: null,
  pixPayload: null,
  pixQrBase64: null,
  status: "PENDING",
  totalCents: 1000,
  ...patch,
});

export const makeSubscription = (
  patch: Partial<Subscription> = {}
): Subscription => ({
  accountId: "acc_1",
  asaasSubscriptionId: "sub_1",
  cancelAt: null,
  canceledAt: null,
  cardBrand: null,
  cardExpiry: null,
  cardLast4: null,
  createdAt: new Date(),
  currentPeriodEnd: null,
  currentPeriodStart: null,
  cycle: "MONTHLY",
  dunningReminderSentAt: null,
  encryptedCardToken: null,
  id: randomUUID(),
  nextDueDate: "2026-10-10",
  pastDueSince: null,
  planSlug: "basico",
  status: "TRIALING",
  suspendedAt: null,
  trialEndsAt: null,
  updatedAt: new Date(),
  ...patch,
});

export const makePayment = (patch: Partial<AsaasPayment> = {}): AsaasPayment => ({
  billingType: "CREDIT_CARD",
  customer: "cus_1",
  dueDate: "2026-10-10",
  id: "pay_1",
  paymentDate: "2026-10-10",
  status: "CONFIRMED",
  subscription: null,
  value: 10,
  ...patch,
});

export class FakeInvoices {
  rows = new Map<string, Invoice>();

  add(invoice: Invoice): Invoice {
    this.rows.set(invoice.id, invoice);
    return invoice;
  }

  async byId(id: string) {
    return this.rows.get(id);
  }

  async byAsaasPaymentId(paymentId: string) {
    return [...this.rows.values()].find((r) => r.asaasPaymentId === paymentId);
  }

  async upsertSubscriptionInvoice(input: {
    accountId: string;
    description: string;
    payment: AsaasPayment;
  }) {
    const existing = await this.byAsaasPaymentId(input.payment.id);
    if (existing) {
      existing.dueDate = input.payment.dueDate;
      return existing;
    }
    return this.add(
      makeInvoice({
        accountId: input.accountId,
        asaasPaymentId: input.payment.id,
        description: input.description,
        dueDate: input.payment.dueDate,
        kind: "SUBSCRIPTION",
        totalCents: toCents(input.payment.value),
      })
    );
  }

  async markPaid(id: string, paidAt: Date) {
    const row = this.rows.get(id);
    if (!row || !["PENDING", "OVERDUE"].includes(row.status)) {
      return false;
    }
    row.status = "PAID";
    row.paidAt = paidAt;
    return true;
  }

  async setStatus(id: string, status: Invoice["status"]) {
    const row = this.rows.get(id);
    if (row) {
      row.status = status;
    }
  }

  async markOverdue(id: string) {
    const row = this.rows.get(id);
    if (row?.status === "PENDING") {
      row.status = "OVERDUE";
    }
  }

  async hasOverdueDebt(accountId: string) {
    return [...this.rows.values()].some(
      (r) =>
        r.accountId === accountId &&
        r.kind !== "ONE_OFF" &&
        r.status === "OVERDUE"
    );
  }

  async claimFulfillment(id: string) {
    const row = this.rows.get(id);
    if (!row || row.status !== "PAID" || row.fulfilledAt) {
      return false;
    }
    row.fulfilledAt = new Date();
    return true;
  }

  async releaseFulfillment(id: string) {
    const row = this.rows.get(id);
    if (row) {
      row.fulfilledAt = null;
    }
  }
}

export class FakeSubscriptions {
  rows = new Map<string, Subscription>();

  add(sub: Subscription): Subscription {
    this.rows.set(sub.accountId, sub);
    return sub;
  }

  async byAccount(accountId: string) {
    return this.rows.get(accountId);
  }

  async byAsaasId(asaasId: string) {
    return [...this.rows.values()].find(
      (r) => r.asaasSubscriptionId === asaasId
    );
  }

  async update(accountId: string, patch: Partial<Subscription>) {
    const row = this.rows.get(accountId);
    if (row) {
      // Cópia nova, como uma releitura do banco devolveria.
      this.rows.set(accountId, { ...row, ...patch });
    }
  }
}

export class FakeEvents {
  rows = new Map<string, WebhookEvent>();

  async insertIfNew(input: {
    asaasEventId: string;
    asaasPaymentId: string | null;
    event: string;
    payload: Record<string, unknown>;
  }) {
    if ([...this.rows.values()].some((r) => r.asaasEventId === input.asaasEventId)) {
      return null;
    }
    const id = randomUUID();
    this.rows.set(id, {
      ...input,
      accountId: null,
      createdAt: new Date(),
      error: null,
      id,
      processedAt: null,
      status: "RECEIVED",
    });
    return id;
  }

  async byId(id: string) {
    return this.rows.get(id);
  }

  async finish(
    id: string,
    outcome: WebhookOutcome,
    details: { accountId?: string | null; error?: string | null }
  ) {
    const row = this.rows.get(id);
    if (row) {
      row.status = outcome;
      row.error = details.error ?? null;
      row.processedAt = new Date();
      if (details.accountId !== undefined) {
        row.accountId = details.accountId;
      }
    }
  }
}
