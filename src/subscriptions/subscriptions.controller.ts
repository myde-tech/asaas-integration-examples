import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";

import {
  changePlanBody,
  checkoutBody,
  updateCardBody,
} from "../billing/billing.schemas";
import type {
  CardBody,
  ChangePlanBody,
  CheckoutBody,
} from "../billing/billing.schemas";
import { PLANS } from "../billing/plans";
import { ZodBody } from "../common/zod-body.pipe";
import type { Subscription } from "../db/schema";
import { SubscriptionsService } from "./subscriptions.service";

/** O que a API devolve da assinatura: nunca o token do cartão, nem cifrado. */
const toResponse = (sub: Subscription) => {
  const { encryptedCardToken: _omit, ...rest } = sub;
  return rest;
};

/** ⚠️ Sem autenticação (exemplo) — ver o aviso em `CustomersController`. */
@Controller()
export class SubscriptionsController {
  constructor(private readonly subscriptions: SubscriptionsService) {}

  @Get("plans")
  plans() {
    return PLANS;
  }

  @Get("subscriptions/:accountId")
  async get(@Param("accountId") accountId: string) {
    const sub = await this.subscriptions.get(accountId);
    if (!sub) {
      throw new NotFoundException("Sem assinatura");
    }
    return toResponse(sub);
  }

  /** O gate: o seu produto pergunta isto antes de liberar o uso. */
  @Get("subscriptions/:accountId/access")
  async access(@Param("accountId") accountId: string) {
    return await this.subscriptions.access(accountId);
  }

  @Post("subscriptions/:accountId")
  async checkout(
    @Param("accountId") accountId: string,
    @Body(new ZodBody(checkoutBody)) body: CheckoutBody,
    @Req() request: FastifyRequest
  ) {
    return toResponse(
      await this.subscriptions.checkout(accountId, body, request.ip)
    );
  }

  @Put("subscriptions/:accountId/plan")
  async changePlan(
    @Param("accountId") accountId: string,
    @Body(new ZodBody(changePlanBody)) body: ChangePlanBody
  ) {
    return toResponse(await this.subscriptions.changePlan(accountId, body));
  }

  @Put("subscriptions/:accountId/card")
  async updateCard(
    @Param("accountId") accountId: string,
    @Body(new ZodBody(updateCardBody)) body: { card: CardBody },
    @Req() request: FastifyRequest
  ) {
    return toResponse(
      await this.subscriptions.updateCard(accountId, body.card, request.ip)
    );
  }

  @Delete("subscriptions/:accountId")
  async cancel(@Param("accountId") accountId: string) {
    return toResponse(await this.subscriptions.cancel(accountId));
  }
}
