import { ConflictException, Injectable } from "@nestjs/common";

import { AsaasClient } from "../asaas/asaas.client";
import type { AsaasCardToken } from "../asaas/asaas.types";
import type { CardBody, CustomerBody } from "../billing/billing.schemas";
import { mapAsaasError } from "../billing/map-asaas-error";
import type { Customer } from "../db/schema";
import { CustomersRepository } from "./customers.repository";

/**
 * Customer e cartão.
 *
 * - UM customer no Asaas por cliente seu: crie na 1ª cobrança, guarde o
 *   `cus_…` e atualize (não recrie) quando os dados mudarem. Customers
 *   duplicados espalham cobranças e quebram a reconciliação.
 * - `externalReference` do customer = o id da conta no SEU sistema.
 * - O cartão é tokenizado com o holder info do PRÓPRIO customer (o antifraude
 *   do Asaas cruza CPF, CEP e telefone).
 */
@Injectable()
export class CustomersService {
  constructor(
    private readonly asaas: AsaasClient,
    private readonly repo: CustomersRepository
  ) {}

  async get(accountId: string): Promise<Customer | undefined> {
    return await this.repo.byAccount(accountId);
  }

  /** Cria ou atualiza o customer no Asaas e grava a linha local. */
  async ensureCustomer(
    accountId: string,
    body: CustomerBody
  ): Promise<Customer> {
    this.asaas.assertEnabled();
    const existing = await this.repo.byAccount(accountId);
    const input = {
      address: body.address,
      addressNumber: body.addressNumber,
      complement: body.complement,
      cpfCnpj: body.cpfCnpj,
      email: body.email,
      externalReference: accountId,
      mobilePhone: body.phone,
      name: body.name,
      postalCode: body.postalCode,
      province: body.province,
    };
    let asaasCustomerId = existing?.asaasCustomerId ?? null;
    try {
      if (asaasCustomerId) {
        await this.asaas.updateCustomer(asaasCustomerId, input);
      } else {
        asaasCustomerId = (await this.asaas.createCustomer(input)).id;
      }
    } catch (error) {
      mapAsaasError(error);
    }
    return await this.repo.save(accountId, body, asaasCustomerId);
  }

  /** O customer local, exigindo que já exista no Asaas (409 senão). */
  async requireAsaasCustomer(
    accountId: string
  ): Promise<Customer & { asaasCustomerId: string }> {
    const customer = await this.repo.byAccount(accountId);
    if (!customer?.asaasCustomerId) {
      throw new ConflictException({
        code: "CUSTOMER_REQUIRED",
        message: "Informe os dados de cobrança antes.",
      });
    }
    return customer as Customer & { asaasCustomerId: string };
  }

  /**
   * Cartão → token. `remoteIp` é o IP de quem está COMPRANDO (antifraude);
   * atrás de proxy/ALB, confira o `trustProxy` (ver `main.ts`).
   */
  async tokenize(
    customer: Customer & { asaasCustomerId: string },
    card: CardBody,
    remoteIp: string
  ): Promise<AsaasCardToken> {
    try {
      return await this.asaas.tokenizeCard({
        creditCard: card,
        creditCardHolderInfo: {
          addressComplement: customer.complement ?? undefined,
          addressNumber: customer.addressNumber,
          cpfCnpj: customer.cpfCnpj,
          email: customer.email,
          mobilePhone: customer.phone,
          name: customer.name,
          phone: customer.phone,
          postalCode: customer.postalCode,
        },
        customer: customer.asaasCustomerId,
        remoteIp,
      });
    } catch (error) {
      return mapAsaasError(error);
    }
  }
}
