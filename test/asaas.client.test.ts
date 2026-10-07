import { HttpException } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AsaasApiError } from "../src/asaas/asaas-api.error";
import { AsaasClient } from "../src/asaas/asaas.client";
import { mapAsaasError } from "../src/billing/map-asaas-error";
import { logger } from "./fakes";

const client = (apiKey: string | null = "test-key") =>
  new AsaasClient(logger as never, {
    apiKey: apiKey ?? undefined,
    environment: "sandbox",
  });

const stubFetch = (status: number, body: unknown) => {
  const fetchMock = vi.fn(() => Promise.resolve(Response.json(body, { status })));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

const card = {
  creditCard: {
    ccv: "123",
    expiryMonth: "12",
    expiryYear: "2030",
    holderName: "Fulano",
    number: "4111111111111111",
  },
  creditCardHolderInfo: {
    addressNumber: "1",
    cpfCnpj: "12345678909",
    email: "a@b.com",
    name: "Fulano",
    phone: "11999999999",
    postalCode: "01001000",
  },
  customer: "cus_1",
  remoteIp: "203.0.113.10",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("AsaasClient", () => {
  it("chama o host do sandbox com o header access_token", async () => {
    const fetchMock = stubFetch(200, { cpfCnpj: "1", id: "cus_1", name: "X" });
    const customer = await client().createCustomer({ cpfCnpj: "1", name: "X" });
    expect(customer.id).toBe("cus_1");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api-sandbox.asaas.com/v3/customers");
    expect((init.headers as Record<string, string>).access_token).toBe("test-key");
    expect(init.method).toBe("POST");
  });

  it("sem chave: 503 BILLING_DISABLED sem tocar a rede", async () => {
    const fetchMock = stubFetch(200, {});
    await expect(client(null).getPayment("pay_1")).rejects.toMatchObject({
      status: 503,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("traduz errors[0].description e NUNCA loga o corpo (PAN/CVV)", async () => {
    stubFetch(400, {
      errors: [{ code: "invalid_creditCard", description: "Cartão recusado" }],
    });
    const failure = await client().tokenizeCard(card).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(AsaasApiError);
    expect((failure as AsaasApiError).description).toBe("Cartão recusado");
    expect((failure as AsaasApiError).isClientError).toBe(true);
    const logged = JSON.stringify(logger.warn.mock.calls);
    expect(logged).not.toContain("4111111111111111");
    expect(logged).not.toContain('"123"');
  });

  it("falha de rede vira erro transitório (httpStatus 0)", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("ECONNRESET"))));
    const failure = (await client()
      .getPayment("pay_1")
      .catch((e: unknown) => e)) as AsaasApiError;
    expect(failure.httpStatus).toBe(0);
    expect(failure.isTransient).toBe(true);
  });
});

describe("mapAsaasError", () => {
  const statusOf = (error: AsaasApiError) => {
    try {
      mapAsaasError(error);
    } catch (mapped) {
      return (mapped as HttpException).getStatus();
    }
    return 0;
  };

  it("4xx de dado → 402; 429/5xx/rede → 503; 401/403 → 500", () => {
    expect(statusOf(new AsaasApiError({ description: "x", httpStatus: 400 }))).toBe(402);
    expect(statusOf(new AsaasApiError({ description: "x", httpStatus: 429 }))).toBe(503);
    expect(statusOf(new AsaasApiError({ description: "x", httpStatus: 502 }))).toBe(503);
    expect(statusOf(new AsaasApiError({ description: "x", httpStatus: 0 }))).toBe(503);
    expect(statusOf(new AsaasApiError({ description: "x", httpStatus: 401 }))).toBe(500);
  });
});
