import { BadRequestException } from "@nestjs/common";

import type { BillingCycle } from "./dates.util";

/**
 * Catálogo de planos do exemplo — estático, em código. No seu projeto ele
 * provavelmente vem do banco; o que importa para o Asaas é só o PREÇO do
 * ciclo (vira `value` da assinatura) e os dias de teste (viram `nextDueDate`).
 */
export interface Plan {
  name: string;
  priceMonthlyCents: number;
  /** Anual = cobrança única por ano (cycle YEARLY no Asaas). */
  priceYearlyCents: number;
  slug: string;
  /** Dias até a 1ª cobrança. 0 = cobra hoje. */
  trialDays: number;
}

export const PLANS: readonly Plan[] = [
  {
    name: "Básico",
    priceMonthlyCents: 9900,
    priceYearlyCents: 99_000,
    slug: "basico",
    trialDays: 7,
  },
  {
    name: "Pro",
    priceMonthlyCents: 29_900,
    priceYearlyCents: 299_000,
    slug: "pro",
    trialDays: 0,
  },
];

export const planBySlugOr400 = (slug: string): Plan => {
  const plan = PLANS.find((p) => p.slug === slug);
  if (!plan) {
    throw new BadRequestException({
      code: "PLAN_UNKNOWN",
      message: `Plano desconhecido: ${slug}`,
    });
  }
  return plan;
};

export const planPriceCents = (plan: Plan, cycle: BillingCycle): number =>
  cycle === "YEARLY" ? plan.priceYearlyCents : plan.priceMonthlyCents;
