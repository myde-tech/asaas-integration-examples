import {
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  ServiceUnavailableException,
} from "@nestjs/common";

import { AsaasApiError } from "../asaas/asaas-api.error";

/**
 * Erro do Asaas → resposta ao SEU cliente:
 *
 * - recusa de dado (cartão, CPF, valor) → **402 `CARD_DECLINED`** com a
 *   `description` do Asaas, que já vem em pt-BR e pode ir direto para a tela;
 * - rede/timeout/429/5xx → **503 `BILLING_UNAVAILABLE`** ("tente mais tarde");
 * - 401/403 → **500**: a chave é configuração SUA; não diga ao cliente que o
 *   cartão dele foi recusado quando o problema é a sua credencial.
 *
 * Qualquer outro erro passa adiante sem tradução.
 */
export const mapAsaasError = (error: unknown): never => {
  if (error instanceof AsaasApiError) {
    if (error.isClientError) {
      throw new HttpException(
        { code: "CARD_DECLINED", message: error.description },
        HttpStatus.PAYMENT_REQUIRED
      );
    }
    if (error.isTransient) {
      throw new ServiceUnavailableException({
        code: "BILLING_UNAVAILABLE",
        message: error.description,
      });
    }
    throw new InternalServerErrorException(
      "Cobrança indisponível: credencial do Asaas inválida. Avise o suporte."
    );
  }
  throw error;
};
