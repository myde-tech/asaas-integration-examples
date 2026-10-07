import {
  Inject,
  Injectable,
  ServiceUnavailableException,
} from "@nestjs/common";
import { PinoLogger } from "nestjs-pino";

import { AsaasApiError } from "./asaas-api.error";
import type {
  AsaasBillingType,
  AsaasBoletoLine,
  AsaasCardHolderInfo,
  AsaasCardInput,
  AsaasCardToken,
  AsaasCustomer,
  AsaasCustomerInput,
  AsaasCycle,
  AsaasEnvironment,
  AsaasErrorBody,
  AsaasPayment,
  AsaasPixQr,
  AsaasSubscription,
} from "./asaas.types";

/**
 * Cliente HTTP do Asaas (API v3): `fetch` com timeout, JSON, erro tipado.
 *
 * - Host FIXO por ambiente — nunca monte a URL a partir de dado de usuário.
 * - Autenticação pelo header `access_token` (não é `Authorization: Bearer`).
 * - ⚠️ NUNCA loga o body de saída: tokenização e cobrança por cartão carregam
 *   PAN e CVV. O `warn` de falha leva só método, path, status e a
 *   `description` do Asaas.
 * - Sem chave (`enabled = false`) toda chamada responde 503
 *   `BILLING_DISABLED` ANTES de tocar a rede.
 */

export const ASAAS_CONFIG = Symbol("ASAAS_CONFIG");

export interface AsaasConfig {
  apiKey: string | undefined;
  environment: AsaasEnvironment;
}

const BASE_URL: Record<AsaasEnvironment, string> = {
  production: "https://api.asaas.com",
  sandbox: "https://api-sandbox.asaas.com",
};

/** Tokenizar é rápido; assinatura e cobrança podem processar cartão na hora. */
const TIMEOUT_MS = { default: 15_000, payment: 30_000, tokenize: 10_000 };

@Injectable()
export class AsaasClient {
  constructor(
    private readonly logger: PinoLogger,
    @Inject(ASAAS_CONFIG) private readonly config: AsaasConfig
  ) {
    this.logger.setContext(AsaasClient.name);
  }

  get enabled(): boolean {
    return Boolean(this.config.apiKey);
  }

  /** 503 `BILLING_DISABLED` — a tela esconde os botões de cobrança. */
  assertEnabled(): void {
    if (!this.enabled) {
      throw new ServiceUnavailableException({
        code: "BILLING_DISABLED",
        message: "Cobrança desligada neste ambiente.",
      });
    }
  }

  // ── Customers ─────────────────────────────────────────────────────────
  // Todo pagamento e toda assinatura pertencem a um customer. Crie UM por
  // cliente seu e guarde o id (`cus_…`); reutilize nas próximas cobranças.

  createCustomer(input: AsaasCustomerInput): Promise<AsaasCustomer> {
    return this.request("POST", "/customers", input);
  }

  updateCustomer(
    id: string,
    input: Partial<AsaasCustomerInput>
  ): Promise<AsaasCustomer> {
    return this.request("PUT", `/customers/${encodeURIComponent(id)}`, input);
  }

  // ── Cartão ────────────────────────────────────────────────────────────
  // Tokenize UMA vez e cobre com o token dali em diante: o PAN não volta a
  // passar pelo seu servidor. `remoteIp` é o IP do COMPRADOR (antifraude).

  tokenizeCard(input: {
    creditCard: AsaasCardInput;
    creditCardHolderInfo: AsaasCardHolderInfo;
    customer: string;
    remoteIp: string;
  }): Promise<AsaasCardToken> {
    return this.request(
      "POST",
      "/creditCard/tokenize",
      input,
      TIMEOUT_MS.tokenize
    );
  }

  // ── Assinaturas ───────────────────────────────────────────────────────
  // O Asaas gera uma cobrança (payment) por ciclo, sozinho, e avisa pelo
  // webhook. `nextDueDate` é a data da PRIMEIRA cobrança — daí o trial.

  createSubscription(input: {
    billingType: AsaasBillingType;
    creditCardToken?: string;
    customer: string;
    cycle: AsaasCycle;
    description?: string;
    externalReference?: string;
    nextDueDate: string;
    remoteIp?: string;
    value: number;
  }): Promise<AsaasSubscription> {
    return this.request("POST", "/subscriptions", input, TIMEOUT_MS.payment);
  }

  updateSubscription(
    id: string,
    patch: {
      billingType?: AsaasBillingType;
      creditCardToken?: string;
      cycle?: AsaasCycle;
      /** Data da PRÓXIMA cobrança a ser gerada; não mexe na já gerada. */
      nextDueDate?: string;
      /** `INACTIVE` pausa a geração de cobranças; voltar a `ACTIVE` exige `nextDueDate`. */
      status?: "ACTIVE" | "INACTIVE";
      /**
       * Sem isto, valor e forma de pagamento novos só valem para as cobranças
       * FUTURAS; `true` aplica também às já geradas e pendentes.
       */
      updatePendingPayments?: boolean;
      value?: number;
    }
  ): Promise<AsaasSubscription> {
    return this.request(
      "PUT",
      `/subscriptions/${encodeURIComponent(id)}`,
      patch,
      TIMEOUT_MS.payment
    );
  }

  getSubscription(id: string): Promise<AsaasSubscription> {
    return this.request("GET", `/subscriptions/${encodeURIComponent(id)}`);
  }

  /** Encerra a recorrência. Cobranças já pagas não são estornadas. */
  deleteSubscription(id: string): Promise<{ deleted: boolean; id: string }> {
    return this.request("DELETE", `/subscriptions/${encodeURIComponent(id)}`);
  }

  // ── Cobranças (payments) ──────────────────────────────────────────────

  createPayment(input: {
    billingType: AsaasBillingType;
    creditCardToken?: string;
    customer: string;
    description?: string;
    dueDate: string;
    /** Use o id da SUA fatura: é como o webhook acha a fatura certa. */
    externalReference?: string;
    remoteIp?: string;
    value: number;
  }): Promise<AsaasPayment> {
    return this.request("POST", "/payments", input, TIMEOUT_MS.payment);
  }

  getPayment(id: string): Promise<AsaasPayment> {
    return this.request("GET", `/payments/${encodeURIComponent(id)}`);
  }

  async listPayments(params: {
    externalReference?: string;
    subscription?: string;
  }): Promise<AsaasPayment[]> {
    const query = new URLSearchParams();
    if (params.subscription) {
      query.set("subscription", params.subscription);
    }
    if (params.externalReference) {
      query.set("externalReference", params.externalReference);
    }
    // Página única de 100: suficiente para reconciliar uma assinatura. Para
    // listagens grandes, pagine com `offset` até `hasMore = false`.
    query.set("limit", "100");
    const page = await this.request<{ data?: AsaasPayment[] }>(
      "GET",
      `/payments?${query.toString()}`
    );
    return page.data ?? [];
  }

  /** Cancela uma cobrança em aberto (vira `PAYMENT_DELETED` no webhook). */
  deletePayment(id: string): Promise<{ deleted: boolean; id: string }> {
    return this.request("DELETE", `/payments/${encodeURIComponent(id)}`);
  }

  getPixQrCode(paymentId: string): Promise<AsaasPixQr> {
    return this.request(
      "GET",
      `/payments/${encodeURIComponent(paymentId)}/pixQrCode`
    );
  }

  getBoletoLine(paymentId: string): Promise<AsaasBoletoLine> {
    return this.request(
      "GET",
      `/payments/${encodeURIComponent(paymentId)}/identificationField`
    );
  }

  // ── Núcleo ────────────────────────────────────────────────────────────

  private async request<T>(
    method: "DELETE" | "GET" | "POST" | "PUT",
    path: string,
    body?: unknown,
    timeoutMs: number = TIMEOUT_MS.default
  ): Promise<T> {
    this.assertEnabled();
    const url = `${BASE_URL[this.config.environment]}/v3${path}`;
    let response: Response;
    try {
      response = await fetch(url, {
        ...(body === undefined || method === "GET"
          ? {}
          : { body: JSON.stringify(body) }),
        headers: {
          accept: "application/json",
          access_token: this.config.apiKey ?? "",
          "content-type": "application/json",
          "user-agent": "asaas-integration-examples/1.0",
        },
        method,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      this.logger.warn(
        { error: (error as Error).message, method, path },
        "Asaas indisponível (rede/timeout)"
      );
      throw new AsaasApiError({
        description:
          "Não conseguimos falar com o Asaas. Tente de novo em instantes.",
        httpStatus: 0,
      });
    }
    const text = await response.text();
    const json = text ? parseJson(text) : null;
    if (!response.ok) {
      const first = (json as AsaasErrorBody | null)?.errors?.[0];
      const description =
        first?.description ?? `Asaas respondeu ${response.status}`;
      this.logger.warn(
        { code: first?.code, method, path, status: response.status },
        `Asaas recusou a chamada: ${description}`
      );
      throw new AsaasApiError({
        code: first?.code,
        description,
        httpStatus: response.status,
      });
    }
    return (json ?? {}) as T;
  }
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
