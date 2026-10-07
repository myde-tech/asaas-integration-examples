import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";

import { oneOffBody } from "../billing/billing.schemas";
import type { OneOffBody } from "../billing/billing.schemas";
import { ZodBody } from "../common/zod-body.pipe";
import { PaymentsService } from "./payments.service";

const usageBody = z.object({
  amountCents: z.number().int().min(0),
  description: z.string().min(1).max(200),
});

/** ⚠️ Sem autenticação (exemplo) — ver o aviso em `CustomersController`. */
@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  /** Cobrança avulsa: PIX, boleto, cartão ou UNDEFINED. */
  @Post("payments/:accountId")
  async createOneOff(
    @Param("accountId") accountId: string,
    @Body(new ZodBody(oneOffBody)) body: OneOffBody,
    @Req() request: FastifyRequest
  ) {
    return await this.payments.createOneOff(accountId, body, request.ip);
  }

  /** "Já paguei, verificar": relê no Asaas e aplica o estado. */
  @Post("payments/:accountId/verify")
  async verify(@Param("accountId") accountId: string) {
    return await this.payments.verify(accountId);
  }

  @Get("invoices/:accountId")
  async list(@Param("accountId") accountId: string) {
    return await this.payments.listInvoices(accountId);
  }

  @Get("invoices/:accountId/:invoiceId/pix")
  async pix(
    @Param("accountId") accountId: string,
    @Param("invoiceId", ParseUUIDPipe) invoiceId: string
  ) {
    return await this.payments.invoicePix(accountId, invoiceId);
  }

  /**
   * Simula o seu sistema fechando uma fatura de uso (ex.: consumo do mês).
   * O `ChargePendingScheduler` a cobra nos próximos minutos.
   */
  @Post("invoices/:accountId/usage")
  async createUsage(
    @Param("accountId") accountId: string,
    @Body(new ZodBody(usageBody)) body: z.infer<typeof usageBody>
  ) {
    return await this.payments.createUsageInvoice(accountId, body);
  }
}
