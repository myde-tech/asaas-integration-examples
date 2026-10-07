import { Body, Controller, Get, NotFoundException, Param, Put } from "@nestjs/common";

import { customerBody } from "../billing/billing.schemas";
import type { CustomerBody } from "../billing/billing.schemas";
import { ZodBody } from "../common/zod-body.pipe";
import { CustomersService } from "./customers.service";

/**
 * ⚠️ As rotas de exemplo recebem `accountId` na URL e NÃO têm autenticação.
 * No seu projeto o `accountId` vem da sessão do usuário logado — nunca do
 * cliente — senão qualquer um cobra/cancela a conta de outro.
 */
@Controller("customers")
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get(":accountId")
  async get(@Param("accountId") accountId: string) {
    const customer = await this.customers.get(accountId);
    if (!customer) {
      throw new NotFoundException("Sem dados de cobrança");
    }
    return customer;
  }

  @Put(":accountId")
  async upsert(
    @Param("accountId") accountId: string,
    @Body(new ZodBody(customerBody)) body: CustomerBody
  ) {
    return await this.customers.ensureCustomer(accountId, body);
  }
}
