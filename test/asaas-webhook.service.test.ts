import { beforeEach, describe, expect, it, vi } from "vitest";

import { AsaasWebhookService } from "../src/webhooks/asaas-webhook.service";
import {
  FakeEvents,
  FakeInvoices,
  FakeSubscriptions,
  logger,
  makeInvoice,
  makePayment,
  makeSubscription,
} from "./fakes";

let events: FakeEvents;
let invoices: FakeInvoices;
let subscriptions: FakeSubscriptions;
let fulfillment: { fulfill: ReturnType<typeof vi.fn>; revoke: ReturnType<typeof vi.fn> };
let service: AsaasWebhookService;

beforeEach(() => {
  events = new FakeEvents();
  invoices = new FakeInvoices();
  subscriptions = new FakeSubscriptions();
  fulfillment = { fulfill: vi.fn(), revoke: vi.fn() };
  service = new AsaasWebhookService(
    events as never,
    invoices as never,
    subscriptions as never,
    fulfillment as never,
    logger as never
  );
});

describe("ingest — idempotência", () => {
  it("descarta a entrega repetida do MESMO evento (camada 1)", async () => {
    const invoice = invoices.add(makeInvoice({ asaasPaymentId: "pay_1" }));
    const payload = {
      event: "PAYMENT_CONFIRMED",
      id: "evt_1",
      payment: makePayment({ id: "pay_1" }),
    };
    expect(await service.ingest(payload)).toEqual({
      duplicate: false,
      outcome: "PROCESSED",
    });
    expect(await service.ingest(payload)).toEqual({
      duplicate: true,
      outcome: null,
    });
    expect(invoices.rows.get(invoice.id)?.status).toBe("PAID");
    expect(fulfillment.fulfill).toHaveBeenCalledTimes(1);
  });

  it("CONFIRMED seguido de RECEIVED entrega uma vez só (camadas 2 e 3)", async () => {
    invoices.add(makeInvoice({ asaasPaymentId: "pay_1" }));
    await service.ingest({
      event: "PAYMENT_CONFIRMED",
      id: "evt_1",
      payment: makePayment({ id: "pay_1" }),
    });
    await service.ingest({
      event: "PAYMENT_RECEIVED",
      id: "evt_2",
      payment: makePayment({ id: "pay_1", status: "RECEIVED" }),
    });
    expect(fulfillment.fulfill).toHaveBeenCalledTimes(1);
  });

  it("falha na entrega fica FAILED e o reprocesso entrega depois", async () => {
    const invoice = invoices.add(makeInvoice({ asaasPaymentId: "pay_1" }));
    fulfillment.fulfill.mockRejectedValueOnce(new Error("estoque fora do ar"));
    const payload = {
      event: "PAYMENT_CONFIRMED",
      id: "evt_1",
      payment: makePayment({ id: "pay_1" }),
    };
    expect((await service.ingest(payload)).outcome).toBe("FAILED");
    const [row] = [...events.rows.values()];
    expect(row?.status).toBe("FAILED");
    expect(row?.error).toBe("estoque fora do ar");
    // A fatura JÁ está paga (markPaid não volta a transicionar), mas o claim
    // de entrega foi devolvido — então o reprocesso entrega.
    expect(invoices.rows.get(invoice.id)?.status).toBe("PAID");
    expect(await service.reprocess(row!.id)).toBe("PROCESSED");
    expect(fulfillment.fulfill).toHaveBeenCalledTimes(2);
    expect(invoices.rows.get(invoice.id)?.fulfilledAt).not.toBeNull();
  });

  it("acha a fatura pelo externalReference quando o webhook chega antes do attachPayment", async () => {
    const invoice = invoices.add(makeInvoice());
    await service.ingest({
      event: "PAYMENT_CONFIRMED",
      id: "evt_1",
      payment: makePayment({ externalReference: invoice.id, id: "pay_9" }),
    });
    expect(invoices.rows.get(invoice.id)?.status).toBe("PAID");
  });

  it("cobrança desconhecida é SKIPPED, sem erro", async () => {
    const result = await service.ingest({
      event: "PAYMENT_CONFIRMED",
      id: "evt_1",
      payment: makePayment({ id: "pay_x" }),
    });
    expect(result.outcome).toBe("SKIPPED");
  });
});

describe("assinatura", () => {
  it("PAYMENT_CREATED da assinatura cria a fatura local", async () => {
    subscriptions.add(makeSubscription());
    await service.applyPayment(
      "PAYMENT_CREATED",
      makePayment({ id: "pay_s1", status: "PENDING", subscription: "sub_1" })
    );
    const invoice = await invoices.byAsaasPaymentId("pay_s1");
    expect(invoice?.kind).toBe("SUBSCRIPTION");
    expect(invoice?.status).toBe("PENDING");
  });

  it("1º pagamento: TRIALING → ACTIVE com período e próxima cobrança", async () => {
    subscriptions.add(makeSubscription({ status: "TRIALING" }));
    await service.applyPayment(
      "PAYMENT_CONFIRMED",
      makePayment({ dueDate: "2026-10-10", id: "pay_s1", subscription: "sub_1" })
    );
    const sub = await subscriptions.byAccount("acc_1");
    expect(sub?.status).toBe("ACTIVE");
    expect(sub?.nextDueDate).toBe("2026-11-10");
  });

  it("vencida: ACTIVE → PAST_DUE; paga: volta a ACTIVE", async () => {
    subscriptions.add(makeSubscription({ status: "ACTIVE" }));
    const payment = makePayment({
      id: "pay_s1",
      status: "OVERDUE",
      subscription: "sub_1",
    });
    await service.applyPayment("PAYMENT_OVERDUE", payment);
    expect((await subscriptions.byAccount("acc_1"))?.status).toBe("PAST_DUE");
    await service.applyPayment("PAYMENT_RECEIVED", {
      ...payment,
      status: "RECEIVED",
    });
    const sub = await subscriptions.byAccount("acc_1");
    expect(sub?.status).toBe("ACTIVE");
    expect(sub?.pastDueSince).toBeNull();
  });

  it("SUSPENDED com DUAS mensalidades vencidas só volta quando a última é paga", async () => {
    subscriptions.add(makeSubscription({ status: "SUSPENDED" }));
    for (const [id, dueDate] of [
      ["pay_a", "2026-08-10"],
      ["pay_b", "2026-09-10"],
    ] as const) {
      await service.applyPayment(
        "PAYMENT_OVERDUE",
        makePayment({ dueDate, id, status: "OVERDUE", subscription: "sub_1" })
      );
    }
    await service.applyPayment(
      "PAYMENT_CONFIRMED",
      makePayment({ dueDate: "2026-09-10", id: "pay_b", subscription: "sub_1" })
    );
    expect((await subscriptions.byAccount("acc_1"))?.status).toBe("SUSPENDED");
    await service.applyPayment(
      "PAYMENT_CONFIRMED",
      makePayment({ dueDate: "2026-08-10", id: "pay_a", subscription: "sub_1" })
    );
    const sub = await subscriptions.byAccount("acc_1");
    expect(sub?.status).toBe("ACTIVE");
    // Pagar a fatura de agosto por último não recua o período de setembro.
    expect(sub?.nextDueDate).toBe("2026-10-10");
  });

  it("CANCELED não volta por pagamento atrasado", async () => {
    subscriptions.add(makeSubscription({ status: "CANCELED" }));
    await service.applyPayment(
      "PAYMENT_CONFIRMED",
      makePayment({ id: "pay_s1", subscription: "sub_1" })
    );
    expect((await subscriptions.byAccount("acc_1"))?.status).toBe("CANCELED");
  });

  it("cobrança avulsa vencida não é inadimplência", async () => {
    subscriptions.add(makeSubscription({ status: "ACTIVE" }));
    invoices.add(makeInvoice({ asaasPaymentId: "pay_1", kind: "ONE_OFF" }));
    await service.applyPayment(
      "PAYMENT_OVERDUE",
      makePayment({ id: "pay_1", status: "OVERDUE" })
    );
    expect((await subscriptions.byAccount("acc_1"))?.status).toBe("ACTIVE");
  });

  it("fatura de USO vencida é inadimplência, e paga regulariza", async () => {
    subscriptions.add(makeSubscription({ status: "ACTIVE" }));
    invoices.add(makeInvoice({ asaasPaymentId: "pay_u", kind: "USAGE" }));
    await service.applyPayment(
      "PAYMENT_OVERDUE",
      makePayment({ id: "pay_u", status: "OVERDUE" })
    );
    expect((await subscriptions.byAccount("acc_1"))?.status).toBe("PAST_DUE");
    await service.applyPayment("PAYMENT_CONFIRMED", makePayment({ id: "pay_u" }));
    expect((await subscriptions.byAccount("acc_1"))?.status).toBe("ACTIVE");
  });
});

describe("estorno e exclusão", () => {
  it("REFUNDED marca a fatura e revoga a entrega", async () => {
    const invoice = invoices.add(
      makeInvoice({ asaasPaymentId: "pay_1", fulfilledAt: new Date(), status: "PAID" })
    );
    await service.applyPayment(
      "PAYMENT_REFUNDED",
      makePayment({ id: "pay_1", status: "REFUNDED" })
    );
    expect(invoices.rows.get(invoice.id)?.status).toBe("REFUNDED");
    expect(fulfillment.revoke).toHaveBeenCalledTimes(1);
  });

  it("DELETED cancela a fatura em aberto, mas não a paga", async () => {
    const open = invoices.add(makeInvoice({ asaasPaymentId: "pay_1" }));
    const paid = invoices.add(makeInvoice({ asaasPaymentId: "pay_2", status: "PAID" }));
    await service.applyPayment("PAYMENT_DELETED", makePayment({ id: "pay_1" }));
    await service.applyPayment("PAYMENT_DELETED", makePayment({ id: "pay_2" }));
    expect(invoices.rows.get(open.id)?.status).toBe("CANCELED");
    expect(invoices.rows.get(paid.id)?.status).toBe("PAID");
  });
});

describe("eventFor", () => {
  it("traduz o status lido do Asaas no evento equivalente", () => {
    expect(service.eventFor(makePayment({ status: "RECEIVED" }))).toBe(
      "PAYMENT_CONFIRMED"
    );
    expect(service.eventFor(makePayment({ status: "OVERDUE" }))).toBe(
      "PAYMENT_OVERDUE"
    );
    expect(service.eventFor(makePayment({ status: "PENDING" }))).toBeNull();
  });
});
