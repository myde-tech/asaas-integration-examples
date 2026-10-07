import { Module } from "@nestjs/common";

import { ASAAS_CONFIG, AsaasClient } from "../asaas/asaas.client";
import type { AsaasConfig } from "../asaas/asaas.client";
import { ENCRYPTION_KEY, EncryptionService } from "../common/encryption.service";
import { CustomersController } from "../customers/customers.controller";
import { CustomersRepository } from "../customers/customers.repository";
import { CustomersService } from "../customers/customers.service";
import { env } from "../env";
import { ChargePendingScheduler } from "../jobs/charge-pending.scheduler";
import { DunningScheduler } from "../jobs/dunning.scheduler";
import { ReconciliationScheduler } from "../jobs/reconciliation.scheduler";
import { PaymentsController } from "../payments/payments.controller";
import { PaymentsService } from "../payments/payments.service";
import { SubscriptionsController } from "../subscriptions/subscriptions.controller";
import { SubscriptionsRepository } from "../subscriptions/subscriptions.repository";
import { SubscriptionsService } from "../subscriptions/subscriptions.service";
import {
  AsaasWebhookController,
  WEBHOOK_TOKEN,
} from "../webhooks/asaas-webhook.controller";
import { AsaasWebhookService } from "../webhooks/asaas-webhook.service";
import { WebhookEventsController } from "../webhooks/webhook-events.controller";
import { WebhookEventsRepository } from "../webhooks/webhook-events.repository";
import { FulfillmentService } from "./fulfillment.service";
import { InvoicesRepository } from "./invoices.repository";

/**
 * Tudo de cobrança num módulo só — um exemplo não precisa da fronteira entre
 * módulos, e um grafo de DI único evita o erro clássico de provider fora dos
 * `exports`. Os arquivos estão separados por assunto (customers/,
 * subscriptions/, payments/, webhooks/, jobs/) para a leitura.
 */
@Module({
  controllers: [
    AsaasWebhookController,
    CustomersController,
    PaymentsController,
    SubscriptionsController,
    WebhookEventsController,
  ],
  providers: [
    {
      provide: ASAAS_CONFIG,
      useValue: {
        apiKey: env.ASAAS_API_KEY,
        environment: env.ASAAS_ENV,
      } satisfies AsaasConfig,
    },
    { provide: ENCRYPTION_KEY, useValue: env.ENCRYPTION_KEY },
    // Sem chave do Asaas o webhook responde 503: não há o que receber.
    {
      provide: WEBHOOK_TOKEN,
      useValue: env.BILLING_ENABLED ? env.ASAAS_WEBHOOK_TOKEN : undefined,
    },
    AsaasClient,
    AsaasWebhookService,
    ChargePendingScheduler,
    CustomersRepository,
    CustomersService,
    DunningScheduler,
    EncryptionService,
    FulfillmentService,
    InvoicesRepository,
    PaymentsService,
    ReconciliationScheduler,
    SubscriptionsRepository,
    SubscriptionsService,
    WebhookEventsRepository,
  ],
})
export class BillingModule {}
