import { Inject, Injectable } from "@nestjs/common";
import { eq } from "drizzle-orm";

import type { CustomerBody } from "../billing/billing.schemas";
import { DRIZZLE_DB } from "../db/database.module";
import type { Db } from "../db/database.module";
import { customers } from "../db/schema";
import type { Customer } from "../db/schema";

@Injectable()
export class CustomersRepository {
  constructor(@Inject(DRIZZLE_DB) private readonly db: Db) {}

  async byAccount(accountId: string): Promise<Customer | undefined> {
    return await this.db.query.customers.findFirst({
      where: eq(customers.accountId, accountId),
    });
  }

  async save(
    accountId: string,
    body: CustomerBody,
    asaasCustomerId: string | null
  ): Promise<Customer> {
    const values = {
      address: body.address,
      addressNumber: body.addressNumber,
      asaasCustomerId,
      complement: body.complement ?? null,
      cpfCnpj: body.cpfCnpj,
      email: body.email,
      name: body.name,
      phone: body.phone,
      postalCode: body.postalCode,
      province: body.province,
    };
    const [row] = await this.db
      .insert(customers)
      .values({ ...values, accountId })
      .onConflictDoUpdate({ set: values, target: customers.accountId })
      .returning();
    if (!row) {
      throw new Error("Falha ao gravar o cliente de cobrança");
    }
    return row;
  }
}
