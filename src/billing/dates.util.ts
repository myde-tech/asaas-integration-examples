/**
 * Datas e dinheiro do billing — funções puras.
 *
 * DATAS: o Asaas trabalha com `YYYY-MM-DD` sem fuso, lido no horário de
 * Brasília (`dueDate`, `nextDueDate`, `paymentDate`). Servidores rodam em UTC:
 * às 22h de SP, `new Date().toISOString()` já é o dia SEGUINTE. Por isso
 * "hoje" sai de `Intl` com o fuso explícito, nunca de `toISOString()`.
 *
 * DINHEIRO: guarde centavos inteiros. O Asaas recebe e devolve REAIS como
 * número (`99.9`); converta só na borda, com `toReais`/`toCents`.
 */

export const BILLING_TZ = "America/Sao_Paulo";

/** "Hoje" em SP como `YYYY-MM-DD` (o formato que o Asaas espera). */
export const todayIso = (now = new Date()): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: BILLING_TZ }).format(now);

const parts = (iso: string): [number, number, number] => {
  const [y, m, d] = iso.split("-").map(Number);
  return [y ?? 1970, m ?? 1, d ?? 1];
};

const fromUtc = (date: Date): string => date.toISOString().slice(0, 10);

export const addDays = (iso: string, days: number): string => {
  const [y, m, d] = parts(iso);
  return fromUtc(new Date(Date.UTC(y, m - 1, d + days)));
};

/** Soma meses preservando o dia quando existe (31/01 + 1 mês = 28/02). */
export const addMonths = (iso: string, months: number): string => {
  const [y, m, d] = parts(iso);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)
  ).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return fromUtc(target);
};

export type BillingCycle = "MONTHLY" | "YEARLY";

/** Fim do período que começa em `startIso`, pelo ciclo. */
export const periodEndFor = (startIso: string, cycle: BillingCycle): string =>
  addMonths(startIso, cycle === "YEARLY" ? 12 : 1);

/**
 * `YYYY-MM-DD` → instante (meia-noite em SP). SP é UTC-3 sem horário de verão
 * desde 2019; se isso mudar, troque por uma lib de fuso.
 */
export const isoDateToDate = (iso: string): Date =>
  new Date(`${iso}T00:00:00-03:00`);

/** Reais (número do Asaas) → centavos inteiros. `Math.round` evita 9.99*100 = 998.999…. */
export const toCents = (value: number): number => Math.round(value * 100);

/** Centavos → reais com 2 casas, como o Asaas quer em `value`. */
export const toReais = (cents: number): number => Math.round(cents) / 100;

export const formatBrl = (cents: number): string =>
  (cents / 100).toLocaleString("pt-BR", { currency: "BRL", style: "currency" });
