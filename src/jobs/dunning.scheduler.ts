import { Inject, Injectable } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { and, eq, isNotNull, isNull, lte, ne } from "drizzle-orm";
import { PinoLogger } from "nestjs-pino";

import { AsaasClient } from "../asaas/asaas.client";
import { DRIZZLE_DB } from "../db/database.module";
import type { Db } from "../db/database.module";
import { subscriptions } from "../db/schema";

/** Dias de carência entre o vencimento (PAST_DUE) e a suspensão. */
export const PAST_DUE_GRACE_DAYS = 7;
/** Lembrete no meio da carência. */
const REMINDER_AFTER_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A régua de inadimplência — o que o Asaas NÃO faz por você. O Asaas só diz
 * "venceu" (`PAYMENT_OVERDUE`); quanto tempo de carência dar e o que bloquear
 * é regra SUA:
 *
 *   PAST_DUE há 3 dias → lembrete (uma vez)
 *   PAST_DUE há 7 dias → SUSPENDED
 *   `cancel_at` chegou → CANCELED
 *
 * O pagamento (webhook) volta tudo para ACTIVE. Roda de hora em hora; **o
 * UPDATE condicional é a trava** entre instâncias: só uma vê a linha no
 * `RETURNING`, a outra encontra o status já mudado.
 */
@Injectable()
export class DunningScheduler {
  private running = false;

  constructor(
    @Inject(DRIZZLE_DB) private readonly db: Db,
    private readonly asaas: AsaasClient,
    private readonly logger: PinoLogger
  ) {
    this.logger.setContext(DunningScheduler.name);
  }

  @Cron(CronExpression.EVERY_HOUR)
  async tick(): Promise<void> {
    // Sem cobrança não existe inadimplência: ninguém é suspenso.
    if (this.running || !this.asaas.enabled) {
      return;
    }
    this.running = true;
    try {
      await this.remind();
      await this.suspendOverdue();
      await this.cancelScheduled();
    } catch (error) {
      this.logger.error(
        { error: (error as Error).message },
        "Falha na rodada de inadimplência"
      );
    } finally {
      this.running = false;
    }
  }

  async remind(now = new Date()): Promise<string[]> {
    const rows = await this.db
      .update(subscriptions)
      .set({ dunningReminderSentAt: now })
      .where(
        and(
          eq(subscriptions.status, "PAST_DUE"),
          lte(
            subscriptions.pastDueSince,
            new Date(now.getTime() - REMINDER_AFTER_DAYS * DAY_MS)
          ),
          isNull(subscriptions.dunningReminderSentAt)
        )
      )
      .returning({ accountId: subscriptions.accountId });
    for (const row of rows) {
      // Troque pelo seu e-mail/push: "faltam N dias para a suspensão".
      this.logger.info({ accountId: row.accountId }, "Lembrete de pagamento");
    }
    return rows.map((row) => row.accountId);
  }

  async suspendOverdue(now = new Date()): Promise<string[]> {
    const rows = await this.db
      .update(subscriptions)
      .set({ status: "SUSPENDED", suspendedAt: now })
      .where(
        and(
          eq(subscriptions.status, "PAST_DUE"),
          lte(
            subscriptions.pastDueSince,
            new Date(now.getTime() - PAST_DUE_GRACE_DAYS * DAY_MS)
          )
        )
      )
      .returning({ accountId: subscriptions.accountId });
    for (const row of rows) {
      this.logger.warn(
        { accountId: row.accountId },
        "Conta suspensa por inadimplência"
      );
    }
    return rows.map((row) => row.accountId);
  }

  /** Cancelamento pedido pelo cliente: o acesso acaba no fim do período pago. */
  async cancelScheduled(now = new Date()): Promise<string[]> {
    const rows = await this.db
      .update(subscriptions)
      .set({ canceledAt: now, status: "CANCELED" })
      .where(
        and(
          isNotNull(subscriptions.cancelAt),
          lte(subscriptions.cancelAt, now),
          ne(subscriptions.status, "CANCELED")
        )
      )
      .returning({ accountId: subscriptions.accountId });
    return rows.map((row) => row.accountId);
  }
}
