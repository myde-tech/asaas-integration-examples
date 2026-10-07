/**
 * Tipos da API v3 do Asaas — só os campos que a integração usa. A resposta
 * real traz muito mais; acrescente conforme precisar, sem tornar obrigatório
 * o que o Asaas pode omitir.
 *
 * ⚠️ Valores monetários do Asaas são REAIS em número (`99.9`). Neste repo o
 * dinheiro é guardado em CENTAVOS inteiros e convertido só na borda
 * (`toReais`/`toCents` em `billing/dates.util.ts`).
 *
 * ⚠️ Datas (`dueDate`, `nextDueDate`, `paymentDate`) são `YYYY-MM-DD` sem fuso,
 * lidas no horário de Brasília.
 */

export type AsaasEnvironment = "production" | "sandbox";

/** `UNDEFINED` = o cliente escolhe PIX, boleto ou cartão na página da fatura. */
export type AsaasBillingType = "BOLETO" | "CREDIT_CARD" | "PIX" | "UNDEFINED";

export type AsaasCycle =
  | "BIMONTHLY"
  | "MONTHLY"
  | "QUARTERLY"
  | "SEMIANNUALLY"
  | "WEEKLY"
  | "BIWEEKLY"
  | "YEARLY";

export interface AsaasCustomerInput {
  address?: string;
  addressNumber?: string;
  complement?: string;
  cpfCnpj: string;
  email?: string;
  /** O id do cliente NO SEU sistema. Volta em todo objeto ligado a ele. */
  externalReference?: string;
  mobilePhone?: string;
  name: string;
  /** `true` = o Asaas não manda e-mail/SMS de cobrança ao cliente. */
  notificationDisabled?: boolean;
  postalCode?: string;
  province?: string;
}

export interface AsaasCustomer {
  cpfCnpj: string;
  id: string;
  name: string;
}

export interface AsaasCardInput {
  ccv: string;
  expiryMonth: string;
  expiryYear: string;
  holderName: string;
  number: string;
}

/** Dados do TITULAR do cartão (antifraude). Vêm do cadastro do customer. */
export interface AsaasCardHolderInfo {
  addressComplement?: string;
  addressNumber: string;
  cpfCnpj: string;
  email: string;
  mobilePhone?: string;
  name: string;
  phone: string;
  postalCode: string;
}

export interface AsaasCardToken {
  creditCardBrand: string | null;
  /** Só os últimos 4 dígitos. */
  creditCardNumber: string;
  creditCardToken: string;
}

export interface AsaasSubscription {
  billingType: string;
  cycle: string;
  deleted?: boolean;
  id: string;
  nextDueDate: string;
  status: string;
  value: number;
}

export interface AsaasPayment {
  bankSlipUrl?: string | null;
  billingType: string;
  clientPaymentDate?: string | null;
  confirmedDate?: string | null;
  customer: string;
  dueDate: string;
  externalReference?: string | null;
  id: string;
  /** Página pública da fatura (o cliente paga por ela). */
  invoiceUrl?: string | null;
  netValue?: number;
  paymentDate?: string | null;
  /**
   * PENDING, CONFIRMED (cartão aprovado, dinheiro ainda não caiu), RECEIVED
   * (dinheiro na conta), RECEIVED_IN_CASH, OVERDUE, REFUNDED, … Ver
   * `ASAAS_PAID_STATUSES`.
   */
  status: string;
  /** Id da assinatura quando a cobrança foi gerada por uma. */
  subscription?: string | null;
  value: number;
}

export interface AsaasPixQr {
  /** PNG em base64 (sem o prefixo `data:`). */
  encodedImage: string;
  expirationDate: string;
  /** O "copia e cola". */
  payload: string;
}

export interface AsaasBoletoLine {
  barCode: string;
  /** A linha digitável. */
  identificationField: string;
  nossoNumero: string;
}

export interface AsaasErrorBody {
  errors?: { code?: string; description?: string }[];
}

/**
 * Corpo do webhook. `id` é o id do EVENTO (único por entrega lógica; o Asaas
 * reenvia o mesmo id em retentativas) — é a chave de idempotência.
 */
export interface AsaasWebhookPayload {
  dateCreated?: string;
  event?: string;
  id?: string;
  payment?: AsaasPayment;
}

/** Status de cobrança em que o dinheiro entrou (ou foi garantido, no cartão). */
export const ASAAS_PAID_STATUSES = new Set([
  "CONFIRMED",
  "RECEIVED",
  "RECEIVED_IN_CASH",
]);
