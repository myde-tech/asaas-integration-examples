import { setTimeout as sleep } from "node:timers/promises";

import { Injectable } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { PinoLogger } from "nestjs-pino";

import { AsaasClient } from "../asaas/asaas.client";
import { PaymentsService } from "../payments/payments.service";
import { SubscriptionsRepository } from "../subscriptions/subscriptions.repository";

/** Pausa entre contas: a reconciliação não pode disputar a cota da chave com o checkout. */
const PAUSE_BETWEEN_ACCOUNTS_MS = 250;

/**
 * Rede de segurança para webhook PERDIDO (fila interrompida > 14 dias perde
 * eventos; deploy fora do ar; bug que deixou o evento FAILED). Uma vez por
 * dia, de madrugada em SP, roda o mesmo `verify` do botão "já paguei" em toda
 * conta com assinatura viva. Idempotente: o `applyPayment` só transiciona o
 * que ainda não transicionou.
 *
 * Sequencial e com pausa DE PROPÓSITO: a cota do Asaas é por chave.
 */
@Injectable()
export class ReconciliationScheduler {
  private running = false;

  constructor(
    private readonly asaas: AsaasClient,
    private readonly subscriptions: SubscriptionsRepository,
    private readonly payments: PaymentsService,
    private readonly logger: PinoLogger
  ) {
    this.logger.setContext(ReconciliationScheduler.name);
  }

  /** 04:30 UTC = 01:30 em SP. */
  @Cron("30 4 * * *")
  async daily(): Promise<void> {
    await this.tick();
  }

  async tick(): Promise<{ failed: number; reconciled: number }> {
    const summary = { failed: 0, reconciled: 0 };
    if (this.running || !this.asaas.enabled) {
      return summary;
    }
    this.running = true;
    try {
      for (const accountId of await this.subscriptions.reconcilableAccounts()) {
        try {
          await this.payments.verify(accountId);
          summary.reconciled += 1;
        } catch (error) {
          summary.failed += 1;
          this.logger.warn(
            { accountId, error: (error as Error).message },
            "Reconciliação falhou para a conta"
          );
        }
        await sleep(PAUSE_BETWEEN_ACCOUNTS_MS);
      }
      this.logger.info(summary, "Rodada de reconciliação com o Asaas");
    } finally {
      this.running = false;
    }
    return summary;
  }
}
