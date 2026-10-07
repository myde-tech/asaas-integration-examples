import { HttpException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";

import {
  AsaasWebhookController,
  tokenMatches,
} from "../src/webhooks/asaas-webhook.controller";
import { logger } from "./fakes";

const request = { ip: "203.0.113.10" } as never;

const make = (token: string | undefined, outcome = "PROCESSED") => {
  const service = {
    ingest: vi.fn(() => Promise.resolve({ duplicate: false, outcome })),
  };
  return {
    controller: new AsaasWebhookController(service as never, logger as never, token),
    service,
  };
};

const statusOf = async (promise: Promise<unknown>): Promise<number> => {
  try {
    await promise;
    return 200;
  } catch (error) {
    return (error as HttpException).getStatus();
  }
};

describe("AsaasWebhookController", () => {
  it("503 quando a cobrança está desligada (sem token configurado)", async () => {
    const { controller } = make(undefined);
    expect(await statusOf(controller.receive(request, {}, "x"))).toBe(503);
  });

  it("401 com token errado ou ausente, sem processar nada", async () => {
    const { controller, service } = make("segredo");
    expect(await statusOf(controller.receive(request, {}, "errado"))).toBe(401);
    expect(await statusOf(controller.receive(request, {}, undefined))).toBe(401);
    expect(service.ingest).not.toHaveBeenCalled();
  });

  it("200 com token certo — inclusive quando o processamento FALHOU", async () => {
    const { controller } = make("segredo", "FAILED");
    await expect(
      controller.receive(request, { event: "PAYMENT_CONFIRMED" }, "segredo")
    ).resolves.toEqual({ duplicate: false, received: true });
  });
});

describe("tokenMatches", () => {
  it("compara em tempo constante e recusa tamanhos diferentes", () => {
    expect(tokenMatches("abc", "abc")).toBe(true);
    expect(tokenMatches("abd", "abc")).toBe(false);
    expect(tokenMatches("ab", "abc")).toBe(false);
    expect(tokenMatches(undefined, "abc")).toBe(false);
  });
});
