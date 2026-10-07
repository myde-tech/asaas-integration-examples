import {
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from "@nestjs/common";

import { AsaasWebhookService } from "./asaas-webhook.service";
import { WebhookEventsRepository } from "./webhook-events.repository";

/**
 * Tela de operação: o que chegou do Asaas e o botão "Reprocessar".
 *
 * ⚠️ SEM AUTENTICAÇÃO neste exemplo. No seu projeto, só administrador da
 * plataforma acessa — o payload tem dados de pagamento dos clientes.
 */
@Controller("webhook-events")
export class WebhookEventsController {
  constructor(
    private readonly events: WebhookEventsRepository,
    private readonly webhook: AsaasWebhookService
  ) {}

  @Get()
  async list(
    @Query("limit") limit = "50",
    @Query("offset") offset = "0",
    @Query("onlyFailed") onlyFailed?: string
  ) {
    return await this.events.list({
      limit: Math.min(Number(limit) || 50, 200),
      offset: Number(offset) || 0,
      onlyFailed: onlyFailed === "true",
    });
  }

  @Post(":id/reprocess")
  async reprocess(@Param("id", ParseUUIDPipe) id: string) {
    const outcome = await this.webhook.reprocess(id);
    if (!outcome) {
      throw new NotFoundException("Evento não encontrado");
    }
    return { outcome };
  }
}
