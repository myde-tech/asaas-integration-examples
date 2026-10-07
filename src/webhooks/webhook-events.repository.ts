import { Inject, Injectable } from "@nestjs/common";
import { and, count, desc, eq } from "drizzle-orm";

import { DRIZZLE_DB } from "../db/database.module";
import type { Db } from "../db/database.module";
import { webhookEvents } from "../db/schema";
import type { WebhookEvent } from "../db/schema";

export type WebhookOutcome = "FAILED" | "PROCESSED" | "SKIPPED";

@Injectable()
export class WebhookEventsRepository {
  constructor(@Inject(DRIZZLE_DB) private readonly db: Db) {}

  /**
   * Grava o evento. `null` = o `asaas_event_id` já existia (entrega repetida;
   * o Asaas entrega "pelo menos uma vez").
   */
  async insertIfNew(input: {
    asaasEventId: string;
    asaasPaymentId: string | null;
    event: string;
    payload: Record<string, unknown>;
  }): Promise<string | null> {
    const [row] = await this.db
      .insert(webhookEvents)
      .values(input)
      .onConflictDoNothing({ target: webhookEvents.asaasEventId })
      .returning({ id: webhookEvents.id });
    return row?.id ?? null;
  }

  async byId(id: string): Promise<WebhookEvent | undefined> {
    return await this.db.query.webhookEvents.findFirst({
      where: eq(webhookEvents.id, id),
    });
  }

  async finish(
    id: string,
    outcome: WebhookOutcome,
    details: { accountId?: string | null; error?: string | null }
  ): Promise<void> {
    await this.db
      .update(webhookEvents)
      .set({
        error: details.error ?? null,
        processedAt: new Date(),
        status: outcome,
        ...(details.accountId === undefined
          ? {}
          : { accountId: details.accountId }),
      })
      .where(eq(webhookEvents.id, id));
  }

  async list(query: {
    limit: number;
    offset: number;
    onlyFailed?: boolean;
  }): Promise<{ items: WebhookEvent[]; total: number }> {
    const where = and(
      ...(query.onlyFailed ? [eq(webhookEvents.status, "FAILED")] : [])
    );
    const [items, totals] = await Promise.all([
      this.db
        .select()
        .from(webhookEvents)
        .where(where)
        .orderBy(desc(webhookEvents.createdAt))
        .limit(query.limit)
        .offset(query.offset),
      this.db.select({ total: count() }).from(webhookEvents).where(where),
    ]);
    return { items, total: Number(totals[0]?.total ?? 0) };
  }
}
