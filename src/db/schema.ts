import {
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Quatro tabelas bastam para uma integração completa:
 *
 * - `customers`      — o seu cliente ↔ o customer do Asaas (`cus_…`).
 * - `subscriptions`  — UMA por conta: plano, ciclo, status, token do cartão.
 * - `invoices`       — a SUA fatura. Toda cobrança do Asaas (`pay_…`) aponta
 *                      para uma fatura; a fatura é o que a sua tela mostra.
 * - `webhook_events` — todo evento recebido, com status de processamento.
 *
 * `account_id` é o id do cliente NO SEU sistema (usuário, empresa, tenant).
 * Aqui é texto livre para o exemplo não depender de uma tabela de contas.
 */

export const billingCycle = pgEnum("billing_cycle", ["MONTHLY", "YEARLY"]);

/**
 * TRIALING → ACTIVE → PAST_DUE → SUSPENDED, e CANCELED no fim.
 * Só o webhook (pagamento) e os jobs de inadimplência mudam este status.
 */
export const subscriptionStatus = pgEnum("subscription_status", [
  "TRIALING",
  "ACTIVE",
  "PAST_DUE",
  "SUSPENDED",
  "CANCELED",
]);

/**
 * SUBSCRIPTION = gerada pela assinatura no Asaas (uma por ciclo);
 * ONE_OFF      = cobrança avulsa pedida pelo cliente (cobrada na hora);
 * USAGE        = fatura que o SEU sistema gera (ex.: consumo do mês) e um job
 *                cobra depois, no cartão salvo ou por link de pagamento.
 */
export const invoiceKind = pgEnum("invoice_kind", [
  "SUBSCRIPTION",
  "ONE_OFF",
  "USAGE",
]);

export const invoiceStatus = pgEnum("invoice_status", [
  "PENDING",
  "PAID",
  "OVERDUE",
  "CANCELED",
  "REFUNDED",
]);

export const webhookEventStatus = pgEnum("webhook_event_status", [
  "RECEIVED",
  "PROCESSED",
  "SKIPPED",
  "FAILED",
]);

export const customers = pgTable("customers", {
  accountId: text("account_id").notNull().unique(),
  address: text("address").notNull(),
  addressNumber: text("address_number").notNull(),
  asaasCustomerId: text("asaas_customer_id").unique(),
  complement: text("complement"),
  cpfCnpj: text("cpf_cnpj").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  email: text("email").notNull(),
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  phone: text("phone").notNull(),
  postalCode: text("postal_code").notNull(),
  province: text("province").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const subscriptions = pgTable("subscriptions", {
  accountId: text("account_id").notNull().unique(),
  asaasSubscriptionId: text("asaas_subscription_id").unique(),
  /** Cancelamento agendado (fim do período pago); o job vira CANCELED. */
  cancelAt: timestamp("cancel_at", { withTimezone: true }),
  canceledAt: timestamp("canceled_at", { withTimezone: true }),
  cardBrand: text("card_brand"),
  cardExpiry: text("card_expiry"),
  cardLast4: text("card_last4"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
  currentPeriodStart: timestamp("current_period_start", { withTimezone: true }),
  cycle: billingCycle("cycle").notNull(),
  dunningReminderSentAt: timestamp("dunning_reminder_sent_at", {
    withTimezone: true,
  }),
  /** Token do cartão CIFRADO (AES-256-GCM). Nunca guarde PAN/CVV. */
  encryptedCardToken: text("encrypted_card_token"),
  id: uuid("id").primaryKey().defaultRandom(),
  nextDueDate: date("next_due_date", { mode: "string" }),
  pastDueSince: timestamp("past_due_since", { withTimezone: true }),
  planSlug: text("plan_slug").notNull(),
  status: subscriptionStatus("status").notNull(),
  suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const invoices = pgTable(
  "invoices",
  {
    accountId: text("account_id").notNull(),
    asaasPaymentId: text("asaas_payment_id").unique(),
    /** Tentativas de criar a cobrança no Asaas (job `ChargePendingScheduler`). */
    attempts: integer("attempts").notNull().default(0),
    bankSlipUrl: text("bank_slip_url"),
    billingType: text("billing_type"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    description: text("description").notNull(),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    /**
     * Quando o que foi comprado foi ENTREGUE. É a 3ª camada de idempotência:
     * o efeito do pagamento tem o seu próprio claim, separado do `PAID`.
     */
    fulfilledAt: timestamp("fulfilled_at", { withTimezone: true }),
    id: uuid("id").primaryKey().defaultRandom(),
    invoiceUrl: text("invoice_url"),
    kind: invoiceKind("kind").notNull(),
    lastError: text("last_error"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    pixExpiresAt: timestamp("pix_expires_at", { withTimezone: true }),
    pixPayload: text("pix_payload"),
    pixQrBase64: text("pix_qr_base64"),
    status: invoiceStatus("status").notNull().default("PENDING"),
    totalCents: integer("total_cents").notNull(),
  },
  (t) => [
    index("invoices_account_idx").on(t.accountId, t.createdAt),
    index("invoices_status_idx").on(t.status),
  ]
);

export const webhookEvents = pgTable(
  "webhook_events",
  {
    accountId: text("account_id"),
    /** `payload.id` do Asaas. O UNIQUE é a 1ª camada de idempotência. */
    asaasEventId: text("asaas_event_id").notNull(),
    asaasPaymentId: text("asaas_payment_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    error: text("error"),
    event: text("event").notNull(),
    id: uuid("id").primaryKey().defaultRandom(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    status: webhookEventStatus("status").notNull().default("RECEIVED"),
  },
  (t) => [
    uniqueIndex("webhook_events_asaas_event_id_uq").on(t.asaasEventId),
    index("webhook_events_payment_idx").on(t.asaasPaymentId),
  ]
);

export type Customer = typeof customers.$inferSelect;
export type Subscription = typeof subscriptions.$inferSelect;
export type Invoice = typeof invoices.$inferSelect;
export type InvoiceStatus = Invoice["status"];
export type WebhookEvent = typeof webhookEvents.$inferSelect;
