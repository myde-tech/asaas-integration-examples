import { z } from "zod";

/**
 * Corpos das rotas de exemplo. Os nomes dos campos já são os do Asaas onde
 * dá, para a tradução ser óbvia.
 */

const digits = (min: number, max: number) =>
  z
    .string()
    .transform((value) => value.replace(/\D/gu, ""))
    .pipe(z.string().min(min).max(max));

/** Dados fiscais do pagador. Viram o customer do Asaas E o holder do cartão. */
export const customerBody = z.object({
  address: z.string().min(1),
  addressNumber: z.string().min(1),
  complement: z.string().optional(),
  /** CPF (11) ou CNPJ (14) — valide o dígito no seu projeto. */
  cpfCnpj: digits(11, 14),
  email: z.string().email(),
  name: z.string().min(2),
  phone: digits(10, 11),
  postalCode: digits(8, 8),
  /** Bairro. */
  province: z.string().min(1),
});
export type CustomerBody = z.infer<typeof customerBody>;

/**
 * ⚠️ Cartão em claro só existe DENTRO desta requisição: é tokenizado na hora e
 * descartado. Nunca grave, nunca logue (o logger deste projeto tem `redact`).
 */
export const cardBody = z.object({
  ccv: digits(3, 4),
  expiryMonth: z.string().regex(/^(0[1-9]|1[0-2])$/u),
  expiryYear: z.string().regex(/^\d{4}$/u),
  holderName: z.string().min(2),
  number: digits(13, 19),
});
export type CardBody = z.infer<typeof cardBody>;

export const cycleSchema = z.enum(["MONTHLY", "YEARLY"]);

export const checkoutBody = z.object({
  card: cardBody,
  customer: customerBody,
  cycle: cycleSchema.default("MONTHLY"),
  planSlug: z.string().min(1),
});
export type CheckoutBody = z.infer<typeof checkoutBody>;

export const changePlanBody = z.object({
  cycle: cycleSchema.optional(),
  planSlug: z.string().min(1),
});
export type ChangePlanBody = z.infer<typeof changePlanBody>;

export const updateCardBody = z.object({ card: cardBody });

/**
 * Cobrança avulsa. `method`:
 * - `PIX`         → devolve QR + copia-e-cola;
 * - `BOLETO`      → devolve a URL do PDF e a linha digitável;
 * - `CREDIT_CARD` → cobra o cartão SALVO (ou `card` novo, tokenizado na hora);
 * - `UNDEFINED`   → o cliente escolhe na página do Asaas (`invoiceUrl`).
 */
export const oneOffBody = z.object({
  amountCents: z.number().int().positive(),
  card: cardBody.optional(),
  description: z.string().min(1).max(200),
  /** Dias até o vencimento (PIX/boleto/UNDEFINED). Cartão vence hoje. */
  dueInDays: z.number().int().min(0).max(60).default(1),
  method: z.enum(["PIX", "BOLETO", "CREDIT_CARD", "UNDEFINED"]),
});
export type OneOffBody = z.infer<typeof oneOffBody>;
