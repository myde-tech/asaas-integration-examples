import { Inject, Injectable } from "@nestjs/common";
import { and, eq, isNotNull, ne } from "drizzle-orm";

import { DRIZZLE_DB } from "../db/database.module";
import type { Db } from "../db/database.module";
import { subscriptions } from "../db/schema";
import type { Subscription } from "../db/schema";

export type SubscriptionPatch = Partial<
  Omit<typeof subscriptions.$inferInsert, "accountId" | "id">
>;

@Injectable()
export class SubscriptionsRepository {
  constructor(@Inject(DRIZZLE_DB) private readonly db: Db) {}

  async byAccount(accountId: string): Promise<Subscription | undefined> {
    return await this.db.query.subscriptions.findFirst({
      where: eq(subscriptions.accountId, accountId),
    });
  }

  async byAsaasId(asaasId: string): Promise<Subscription | undefined> {
    return await this.db.query.subscriptions.findFirst({
      where: eq(subscriptions.asaasSubscriptionId, asaasId),
    });
  }

  /** Uma assinatura por conta: recontratar sobrescreve a linha antiga. */
  async upsert(
    accountId: string,
    values: SubscriptionPatch & Pick<Subscription, "cycle" | "planSlug" | "status">
  ): Promise<void> {
    await this.db
      .insert(subscriptions)
      .values({ ...values, accountId })
      .onConflictDoUpdate({ set: values, target: subscriptions.accountId });
  }

  async update(accountId: string, patch: SubscriptionPatch): Promise<void> {
    await this.db
      .update(subscriptions)
      .set(patch)
      .where(eq(subscriptions.accountId, accountId));
  }

  /** Contas com assinatura viva no Asaas — o universo da reconciliação. */
  async reconcilableAccounts(): Promise<string[]> {
    const rows = await this.db
      .select({ accountId: subscriptions.accountId })
      .from(subscriptions)
      .where(
        and(
          isNotNull(subscriptions.asaasSubscriptionId),
          ne(subscriptions.status, "CANCELED")
        )
      );
    return rows.map((row) => row.accountId);
  }
}
