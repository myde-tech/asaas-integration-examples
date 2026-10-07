import { timingSafeEqual } from "node:crypto";

import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { PinoLogger } from "nestjs-pino";

import type { AsaasWebhookPayload } from "../asaas/asaas.types";
import { FixedWindowRateLimiter } from "../common/rate-limit.util";
import { AsaasWebhookService } from "./asaas-webhook.service";

export const WEBHOOK_TOKEN = Symbol("WEBHOOK_TOKEN");

/** O Asaas manda em rajada (virada do dia, fila reativada); o teto só contém abuso. */
const REQUESTS_PER_IP_PER_MINUTE = 600;

/** Comparação em tempo constante: `===` vaza o prefixo certo pelo tempo de resposta. */
export const tokenMatches = (
  received: string | undefined,
  expected: string
): boolean => {
  if (!received) {
    return false;
  }
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * `POST /api/webhooks/asaas` — PÚBLICO (sem auth de usuário), protegido pelo
 * header `asaas-access-token`, que é o token cadastrado no painel do Asaas
 * junto com a URL.
 *
 * Respostas:
 * - **200 sempre que autenticado**, mesmo se o processamento falhar. O Asaas
 *   só considera entregue com 200 e INTERROMPE a fila após 15 falhas
 *   seguidas; o erro fica na linha do evento, para reprocessar.
 * - 401 token errado (quem chamou não é o Asaas);
 * - 503 cobrança desligada ou rate limit (o Asaas tenta de novo depois).
 */
@Controller("webhooks/asaas")
export class AsaasWebhookController {
  private readonly rateLimiter = new FixedWindowRateLimiter();

  constructor(
    private readonly service: AsaasWebhookService,
    private readonly logger: PinoLogger,
    @Inject(WEBHOOK_TOKEN) private readonly expectedToken: string | undefined
  ) {
    this.logger.setContext(AsaasWebhookController.name);
  }

  @Post()
  @HttpCode(200)
  async receive(
    @Req() request: FastifyRequest,
    @Body() payload: AsaasWebhookPayload | undefined,
    @Headers("asaas-access-token") token: string | undefined
  ): Promise<{ duplicate: boolean; received: true }> {
    if (!this.expectedToken) {
      throw new ServiceUnavailableException({
        code: "BILLING_DISABLED",
        message: "Cobrança desligada neste ambiente.",
      });
    }
    const now = Date.now();
    const verdict = this.rateLimiter.take(
      request.ip,
      REQUESTS_PER_IP_PER_MINUTE,
      now
    );
    this.rateLimiter.sweep(now);
    if (!verdict.ok) {
      // Nunca 200 aqui: o evento se perderia. Não-200 = o Asaas re-tenta.
      throw new HttpException("Rate limited", HttpStatus.TOO_MANY_REQUESTS);
    }
    if (!tokenMatches(token, this.expectedToken)) {
      this.logger.warn(
        { event: payload?.event, ip: request.ip },
        "Webhook do Asaas com token inválido"
      );
      throw new UnauthorizedException("Invalid webhook token");
    }
    const { duplicate } = await this.service.ingest(payload ?? {});
    return { duplicate, received: true };
  }
}
