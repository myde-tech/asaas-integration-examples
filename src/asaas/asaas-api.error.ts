/**
 * Erro tipado da API do Asaas.
 *
 * O Asaas responde `{ errors: [{ code, description }] }` — a `description` já
 * vem em pt-BR e é o que a tela mostra ("Cartão recusado", "CPF inválido").
 *
 * ⚠️ O erro NUNCA carrega o payload da request: um filtro de exceção que loga
 * `err` em 5xx gravaria PAN e CVV de uma tokenização no seu log.
 */
export class AsaasApiError extends Error {
  readonly code: string | undefined;
  readonly description: string;
  /** 0 = falha de rede/timeout (não houve resposta do Asaas). */
  readonly httpStatus: number;

  constructor(params: {
    code?: string;
    description: string;
    httpStatus: number;
  }) {
    super(params.description);
    this.name = "AsaasApiError";
    this.code = params.code;
    this.description = params.description;
    this.httpStatus = params.httpStatus;
  }

  /** Chave da API inválida/revogada: configuração SUA, não do cliente. */
  get isAuthError(): boolean {
    return this.httpStatus === 401 || this.httpStatus === 403;
  }

  /**
   * Recusa de DADO enviado (cartão, CPF, valor): 4xx do Asaas. É o que vira
   * 402 `CARD_DECLINED` para o cliente, com a `description` intacta.
   */
  get isClientError(): boolean {
    return (
      this.httpStatus >= 400 &&
      this.httpStatus < 500 &&
      !this.isAuthError &&
      !this.isRateLimited
    );
  }

  /** Cota da chave estourada. Não é culpa do cliente: tente mais tarde. */
  get isRateLimited(): boolean {
    return this.httpStatus === 429;
  }

  /** Rede, timeout, 429 ou 5xx: vale tentar de novo depois. */
  get isTransient(): boolean {
    return (
      this.httpStatus === 0 || this.isRateLimited || this.httpStatus >= 500
    );
  }
}
