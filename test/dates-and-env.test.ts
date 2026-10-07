import { describe, expect, it } from "vitest";

import {
  addDays,
  addMonths,
  periodEndFor,
  toCents,
  todayIso,
  toReais,
} from "../src/billing/dates.util";
import { parseEnv } from "../src/env";

describe("datas no fuso de São Paulo", () => {
  it("às 22h de SP (01h UTC do dia seguinte) ainda é 'hoje' em SP", () => {
    const lateNight = new Date("2026-10-08T01:00:00Z"); // 07/10 22h em SP
    expect(lateNight.toISOString().slice(0, 10)).toBe("2026-10-08");
    expect(todayIso(lateNight)).toBe("2026-10-07");
  });

  it("soma dias e meses preservando o fim do mês", () => {
    expect(addDays("2026-12-30", 5)).toBe("2027-01-04");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(periodEndFor("2026-10-10", "YEARLY")).toBe("2027-10-10");
  });
});

describe("dinheiro", () => {
  it("centavos ↔ reais sem erro de ponto flutuante", () => {
    expect(toCents(9.99)).toBe(999);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toReais(129_700)).toBe(1297);
  });
});

describe("env", () => {
  it("sem chave: cobrança desligada, e o ambiente padrão é sandbox", () => {
    const env = parseEnv({});
    expect(env.BILLING_ENABLED).toBe(false);
    expect(env.ASAAS_ENV).toBe("sandbox");
  });

  it("chave sem token de webhook não sobe (fail-open com dinheiro)", () => {
    expect(() => parseEnv({ ASAAS_API_KEY: "k" })).toThrow(/ASAAS_WEBHOOK_TOKEN/);
  });

  it("production só por padrão em STAGE=prod, e prod recusa chave de cifra de zeros", () => {
    expect(() => parseEnv({ STAGE: "prod" })).toThrow(/ENCRYPTION_KEY/);
    const env = parseEnv({ ENCRYPTION_KEY: "ab".repeat(32), STAGE: "prod" });
    expect(env.ASAAS_ENV).toBe("production");
  });
});
