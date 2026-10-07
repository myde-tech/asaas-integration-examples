import { z } from "zod";

/**
 * Configuração do processo. Três regras que valem para qualquer integração
 * com o Asaas, não só para este exemplo:
 *
 * 1. **Sem `ASAAS_API_KEY` a cobrança fica DESLIGADA**, e a API sobe normal.
 *    As rotas de escrita e o webhook respondem 503 `BILLING_DISABLED`, os jobs
 *    viram no-op. É a degradação suave que deixa dev/CI rodarem sem chave.
 * 2. **Chave sem token de webhook = fail-fast.** Sem o token, qualquer pessoa
 *    que descobrir a URL do webhook marca fatura como paga (fail-open com
 *    dinheiro no meio). Melhor não subir.
 * 3. **`ASAAS_ENV` tem default seguro**: `production` só quando `STAGE=prod`.
 *    Um ambiente de homologação nunca cobra cartão de verdade por engano.
 */

/** `.env` com `CHAVE=` (vazio) chega como "" — tratamos como ausente. */
const optionalString = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().optional()
);

const schema = z.object({
  ASAAS_API_KEY: optionalString,
  ASAAS_ENV: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.enum(["sandbox", "production"]).optional()
  ),
  ASAAS_WEBHOOK_TOKEN: optionalString,
  DATABASE_URL: z
    .string()
    .default("postgresql://asaas:asaas@localhost:5434/asaas_examples"),
  ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-f]{64}$/iu, "ENCRYPTION_KEY precisa de 64 caracteres hex")
    .default("0".repeat(64)),
  LOG_LEVEL: z.string().default("info"),
  PORT: z.coerce.number().default(3010),
  STAGE: z.enum(["dev", "stage", "prod"]).default("dev"),
});

export type Env = z.infer<typeof schema> & {
  ASAAS_ENV: "sandbox" | "production";
  BILLING_ENABLED: boolean;
};

export const parseEnv = (source: NodeJS.ProcessEnv): Env => {
  const raw = schema.parse(source);
  const served = raw.STAGE !== "dev";
  if (served && raw.ENCRYPTION_KEY === "0".repeat(64)) {
    throw new Error(
      `ENCRYPTION_KEY de zeros em ${raw.STAGE}: o token do cartão ficaria com chave previsível.`
    );
  }
  if (raw.ASAAS_API_KEY && !raw.ASAAS_WEBHOOK_TOKEN) {
    throw new Error(
      "ASAAS_API_KEY definida sem ASAAS_WEBHOOK_TOKEN — o webhook aceitaria " +
        "qualquer chamada (fail-open). Defina o token ou remova a chave."
    );
  }
  return {
    ...raw,
    ASAAS_ENV:
      raw.ASAAS_ENV ?? (raw.STAGE === "prod" ? "production" : "sandbox"),
    BILLING_ENABLED: Boolean(raw.ASAAS_API_KEY),
  };
};

export const env: Env = parseEnv(process.env);
