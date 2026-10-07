import { ConflictException, Injectable } from "@nestjs/common";

import { AsaasClient } from "../asaas/asaas.client";
import type { AsaasCardToken } from "../asaas/asaas.types";
import type {
  CardBody,
  ChangePlanBody,
  CheckoutBody,
} from "../billing/billing.schemas";
import {
  addDays,
  isoDateToDate,
  todayIso,
  toReais,
} from "../billing/dates.util";
import { mapAsaasError } from "../billing/map-asaas-error";
import { planBySlugOr400, planPriceCents } from "../billing/plans";
import { EncryptionService } from "../common/encryption.service";
import { CustomersService } from "../customers/customers.service";
import type { Subscription } from "../db/schema";
import { SubscriptionsRepository } from "./subscriptions.repository";

/** O que a sua aplicação pergunta antes de liberar o produto. */
export interface AccessVerdict {
  operational: boolean;
  status: Subscription["status"] | "NONE";
}

/**
 * Assinatura recorrente por cartão: o Asaas gera uma cobrança por ciclo e
 * cobra o cartão tokenizado sozinho; você só reage ao webhook.
 *
 * Status LOCAL (o Asaas não sabe dele):
 *   TRIALING → (1º pagamento) → ACTIVE → (vencida) → PAST_DUE
 *   → (7 dias) → SUSPENDED → (pagou) → ACTIVE;  cancelamento → CANCELED.
 * Quem muda o status por pagamento é SÓ o `AsaasWebhookService`; quem muda
 * por tempo é SÓ o `DunningScheduler`. Este service escreve o contrato
 * (plano, ciclo, cartão) e o cancelamento agendado.
 */
@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly asaas: AsaasClient,
    private readonly customers: CustomersService,
    private readonly repo: SubscriptionsRepository,
    private readonly encryption: EncryptionService
  ) {}

  async get(accountId: string): Promise<Subscription | undefined> {
    return await this.repo.byAccount(accountId);
  }

  /**
   * O gate do seu produto. PAST_DUE ainda opera (é a carência); SUSPENDED e
   * CANCELED não. Leia isto em todo request — com cache curto, se precisar.
   */
  async access(accountId: string): Promise<AccessVerdict> {
    const sub = await this.repo.byAccount(accountId);
    if (!sub) {
      return { operational: false, status: "NONE" };
    }
    return {
      operational: sub.status !== "SUSPENDED" && sub.status !== "CANCELED",
      status: sub.status,
    };
  }

  /**
   * Checkout: customer → token do cartão → assinatura no Asaas → linha local.
   *
   * A ORDEM importa: a falha mais provável (cartão recusado na tokenização)
   * acontece ANTES de existir assinatura no Asaas, então não sobra nada órfão.
   *
   * Trial = `nextDueDate` no futuro: o Asaas só gera a 1ª cobrança nessa
   * data. `trialDays = 0` cobra hoje (status nasce ACTIVE e o webhook
   * `PAYMENT_CONFIRMED` chega em seguida).
   */
  async checkout(
    accountId: string,
    body: CheckoutBody,
    remoteIp: string
  ): Promise<Subscription> {
    this.asaas.assertEnabled();
    const plan = planBySlugOr400(body.planSlug);
    const current = await this.repo.byAccount(accountId);
    if (current?.asaasSubscriptionId && current.status !== "CANCELED") {
      throw new ConflictException({
        code: "SUBSCRIPTION_EXISTS",
        message: "Esta conta já tem assinatura. Use a troca de plano.",
      });
    }
    await this.customers.ensureCustomer(accountId, body.customer);
    const customer = await this.customers.requireAsaasCustomer(accountId);
    const token = await this.customers.tokenize(customer, body.card, remoteIp);

    const hasTrial = plan.trialDays > 0;
    const nextDueDate = addDays(todayIso(), Math.max(0, plan.trialDays));
    let created;
    try {
      created = await this.asaas.createSubscription({
        billingType: "CREDIT_CARD",
        creditCardToken: token.creditCardToken,
        customer: customer.asaasCustomerId,
        cycle: body.cycle,
        description: `Plano ${plan.name}`,
        // Volta em toda cobrança gerada pela assinatura.
        externalReference: accountId,
        nextDueDate,
        remoteIp,
        value: toReais(planPriceCents(plan, body.cycle)),
      });
    } catch (error) {
      mapAsaasError(error);
    }
    const sub = created as NonNullable<typeof created>;
    const dueDate = sub.nextDueDate ?? nextDueDate;
    await this.repo.upsert(accountId, {
      asaasSubscriptionId: sub.id,
      cancelAt: null,
      canceledAt: null,
      currentPeriodEnd: null,
      currentPeriodStart: null,
      cycle: body.cycle,
      dunningReminderSentAt: null,
      nextDueDate: dueDate,
      pastDueSince: null,
      planSlug: plan.slug,
      status: hasTrial ? "TRIALING" : "ACTIVE",
      suspendedAt: null,
      trialEndsAt: hasTrial ? isoDateToDate(dueDate) : null,
      ...this.cardFields(token, body.card),
    });
    return (await this.repo.byAccount(accountId)) as Subscription;
  }

  /**
   * Troca de plano/ciclo: atualiza o `value` da assinatura no Asaas.
   * `updatePendingPayments: true` aplica o preço novo também à cobrança já
   * gerada e ainda não paga. Sem proration — se precisar, gere uma cobrança
   * avulsa da diferença.
   */
  async changePlan(
    accountId: string,
    body: ChangePlanBody
  ): Promise<Subscription> {
    const plan = planBySlugOr400(body.planSlug);
    const current = await this.requireLive(accountId);
    const cycle = body.cycle ?? current.cycle;
    this.asaas.assertEnabled();
    try {
      await this.asaas.updateSubscription(current.asaasSubscriptionId, {
        cycle,
        updatePendingPayments: true,
        value: toReais(planPriceCents(plan, cycle)),
      });
    } catch (error) {
      mapAsaasError(error);
    }
    await this.repo.update(accountId, { cycle, planSlug: plan.slug });
    return (await this.repo.byAccount(accountId)) as Subscription;
  }

  /** Cartão novo: tokeniza e troca o token na assinatura do Asaas. */
  async updateCard(
    accountId: string,
    card: CardBody,
    remoteIp: string
  ): Promise<Subscription> {
    this.asaas.assertEnabled();
    const customer = await this.customers.requireAsaasCustomer(accountId);
    const token = await this.customers.tokenize(customer, card, remoteIp);
    const current = await this.repo.byAccount(accountId);
    if (current?.asaasSubscriptionId && current.status !== "CANCELED") {
      try {
        await this.asaas.updateSubscription(current.asaasSubscriptionId, {
          creditCardToken: token.creditCardToken,
          // A cobrança pendente (ex.: a que falhou no cartão antigo) também
          // passa a usar o cartão novo.
          updatePendingPayments: true,
        });
      } catch (error) {
        mapAsaasError(error);
      }
    }
    await this.repo.update(accountId, this.cardFields(token, card));
    return (await this.repo.byAccount(accountId)) as Subscription;
  }

  /**
   * Cancelamento pelo cliente: encerra a recorrência no Asaas AGORA (nenhuma
   * cobrança nova é gerada) e agenda o fim do acesso para o fim do período
   * já pago (`cancelAt`); o `DunningScheduler` vira CANCELED nessa data.
   */
  async cancel(accountId: string): Promise<Subscription> {
    const current = await this.requireLive(accountId);
    this.asaas.assertEnabled();
    try {
      await this.asaas.deleteSubscription(current.asaasSubscriptionId);
    } catch (error) {
      mapAsaasError(error);
    }
    const cancelAt =
      current.currentPeriodEnd ??
      (current.nextDueDate ? isoDateToDate(current.nextDueDate) : new Date());
    await this.repo.update(accountId, { cancelAt });
    return (await this.repo.byAccount(accountId)) as Subscription;
  }

  /** Token do cartão para cobranças avulsas (decifrado só em memória). */
  async savedCardToken(accountId: string): Promise<string | null> {
    const sub = await this.repo.byAccount(accountId);
    return sub?.encryptedCardToken
      ? this.encryption.decrypt(sub.encryptedCardToken)
      : null;
  }

  private async requireLive(
    accountId: string
  ): Promise<Subscription & { asaasSubscriptionId: string }> {
    const current = await this.repo.byAccount(accountId);
    if (!current?.asaasSubscriptionId || current.status === "CANCELED") {
      throw new ConflictException({
        code: "NO_SUBSCRIPTION",
        message: "Não há assinatura ativa nesta conta.",
      });
    }
    return current as Subscription & { asaasSubscriptionId: string };
  }

  /** O que se guarda do cartão: token CIFRADO + o que a tela mostra. */
  private cardFields(token: AsaasCardToken, card: CardBody) {
    return {
      cardBrand: token.creditCardBrand ?? null,
      cardExpiry: `${card.expiryMonth}/${card.expiryYear}`,
      cardLast4: token.creditCardNumber.slice(-4),
      encryptedCardToken: this.encryption.encrypt(token.creditCardToken),
    };
  }
}
