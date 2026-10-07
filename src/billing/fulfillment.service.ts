import { Injectable } from "@nestjs/common";
import { PinoLogger } from "nestjs-pino";

import type { Invoice } from "../db/schema";

/**
 * O "o que acontece quando o dinheiro entra" de uma cobrança AVULSA — liberar
 * um produto, creditar saldo, emitir nota. É o ponto de extensão do exemplo:
 * troque os logs pela sua regra de negócio.
 *
 * Contrato: o webhook só chama `fulfill` depois de ganhar o claim
 * `InvoicesRepository.claimFulfillment`, então cada fatura é entregue UMA vez
 * mesmo com o Asaas mandando `CONFIRMED` e `RECEIVED`, entregas repetidas e
 * reprocesso manual. Se `fulfill` lançar, o claim é desfeito e o evento fica
 * FAILED, reprocessável.
 */
@Injectable()
export class FulfillmentService {
  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(FulfillmentService.name);
  }

  async fulfill(invoice: Invoice): Promise<void> {
    this.logger.info(
      { accountId: invoice.accountId, invoiceId: invoice.id },
      `Entregar: ${invoice.description}`
    );
  }

  /** Estorno/chargeback: retire o que foi entregue (se fizer sentido). */
  async revoke(invoice: Invoice): Promise<void> {
    this.logger.warn(
      { accountId: invoice.accountId, invoiceId: invoice.id },
      `Estornar entrega: ${invoice.description}`
    );
  }
}
