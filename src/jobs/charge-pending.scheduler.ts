import { Injectable } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { PinoLogger } from "nestjs-pino";

import { AsaasClient } from "../asaas/asaas.client";
import { InvoicesRepository } from "../billing/invoices.repository";
import { PaymentsService } from "../payments/payments.service";

/** Depois disto a fatura para de ser tentada (veja `last_error`). */
const MAX_CHARGE_ATTEMPTS = 5;
const BATCH = 20;

/**
 * Cobra as faturas de USO pendentes (as que o seu sistema gerou: consumo do
 * mês, excedente). Separar GERAR de COBRAR é deliberado: uma
 * indisponibilidade do Asaas no dia do fechamento não impede a fatura de
 * existir — ela só é cobrada na rodada seguinte.
 *
 * O claim (`claimNextUncharged`) é `UPDATE … attempts + 1 … FOR UPDATE SKIP
 * LOCKED`: é a trava entre instâncias E a contagem de tentativas.
 */
@Injectable()
export class ChargePendingScheduler {
  private running = false;

  constructor(
    private readonly asaas: AsaasClient,
    private readonly invoices: InvoicesRepository,
    private readonly payments: PaymentsService,
    private readonly logger: PinoLogger
  ) {
    this.logger.setContext(ChargePendingScheduler.name);
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async tick(): Promise<number> {
    if (this.running || !this.asaas.enabled) {
      return 0;
    }
    this.running = true;
    let processed = 0;
    try {
      for (let i = 0; i < BATCH; i += 1) {
        const invoice = await this.invoices.claimNextUncharged(
          MAX_CHARGE_ATTEMPTS
        );
        if (!invoice) {
          break;
        }
        await this.payments.chargeUsageInvoice(invoice);
        processed += 1;
      }
    } catch (error) {
      this.logger.error(
        { error: (error as Error).message },
        "Falha na rodada de cobrança de faturas de uso"
      );
    } finally {
      this.running = false;
    }
    return processed;
  }
}
