# 01 — Conceitos do Asaas

## Ambientes e autenticação

| Ambiente | Host da API | Painel |
|---|---|---|
| Sandbox | `https://api-sandbox.asaas.com/v3` | `https://sandbox.asaas.com` |
| Produção | `https://api.asaas.com/v3` | `https://www.asaas.com` |

- A chave vai no header **`access_token`** (não `Authorization: Bearer`).
- Chave de sandbox e de produção são diferentes; cada ambiente tem os seus
  customers, cobranças e webhooks.
- Default seguro (`src/env.ts`): `production` só quando `STAGE=prod`. Um
  ambiente de homologação nunca cobra cartão de verdade por engano.

## Os objetos

```
customer (cus_…)  ──┬── subscription (sub_…) ──gera 1 por ciclo──► payment (pay_…)
                    └───────────────────────────────────────────► payment (pay_…)  (avulso)
```

- **Customer** — o pagador (nome, CPF/CNPJ, e-mail, endereço). Crie **um por
  cliente seu**, guarde o `cus_…` e atualize (PUT) quando os dados mudarem.
  Customer duplicado espalha cobranças e quebra a reconciliação.
- **Payment (cobrança)** — uma cobrança com valor, vencimento e forma de
  pagamento. É o objeto que o webhook descreve.
- **Subscription (assinatura)** — uma regra de recorrência: valor, ciclo,
  forma de pagamento e `nextDueDate`. **O Asaas gera um payment por ciclo
  sozinho** e, no cartão, cobra sozinho. Você só reage ao webhook.
- **Token de cartão** — `POST /creditCard/tokenize` troca os dados do cartão
  por um `creditCardToken` reutilizável. Depois disso o PAN não passa mais
  pelo seu servidor.

## `billingType`

| Valor | O que acontece |
|---|---|
| `CREDIT_CARD` | Com `creditCardToken`: cobrado na criação; a resposta já vem `CONFIRMED` (ou erro 400 se recusado). |
| `PIX` | Gera QR dinâmico: `GET /payments/{id}/pixQrCode` → `encodedImage` (PNG base64) + `payload` (copia-e-cola). |
| `BOLETO` | `bankSlipUrl` (PDF) e `GET /payments/{id}/identificationField` (linha digitável). |
| `UNDEFINED` | O cliente escolhe a forma na página `invoiceUrl` do Asaas. Bom para "cartão recusado → pague como quiser". |

## Status de um payment

| Status | Significado | Nosso tratamento |
|---|---|---|
| `PENDING` | Aguardando pagamento | fatura PENDING |
| `CONFIRMED` | Cartão aprovado; dinheiro garantido, ainda não caiu | **pago** |
| `RECEIVED` | Dinheiro na conta (PIX/boleto na hora; cartão ~30 dias depois do CONFIRMED) | **pago** (no-op se já estava) |
| `RECEIVED_IN_CASH` | Baixa manual no painel | **pago** |
| `OVERDUE` | Venceu sem pagamento | fatura OVERDUE; dívida → PAST_DUE |
| `REFUNDED` | Estornado | fatura REFUNDED; revoga a entrega |

Lista usada no código: `ASAAS_PAID_STATUSES` em `src/asaas/asaas.types.ts`.

## Eventos de webhook tratados

`PAYMENT_CREATED`, `PAYMENT_UPDATED`, `PAYMENT_CONFIRMED`, `PAYMENT_RECEIVED`,
`PAYMENT_RECEIVED_IN_CASH`, `PAYMENT_OVERDUE`, `PAYMENT_DELETED`,
`PAYMENT_REFUNDED`, `PAYMENT_CHARGEBACK_REQUESTED`. Os demais (ex.:
`PAYMENT_BANK_SLIP_VIEWED`, eventos de `SUBSCRIPTION_*`) são gravados e
marcados `SKIPPED`. Detalhes em [04-webhook.md](04-webhook.md).

## `externalReference`

Campo livre (string) que você manda e o Asaas devolve em todo objeto/evento.
Use para ligar o objeto do Asaas ao seu:

| Objeto | `externalReference` neste repo |
|---|---|
| customer | id da conta no seu sistema |
| subscription | id da conta |
| payment avulso / de uso | **id da SUA fatura** (UUID) |

O do payment é o mais importante: a cobrança no cartão confirma DENTRO do
`POST /payments`, e o webhook pode chegar antes de você gravar o `pay_…` na
fatura. O `externalReference` é como o webhook a encontra mesmo assim.

## Erros

O Asaas responde `{ "errors": [{ "code": "...", "description": "..." }] }`. A
`description` já vem em pt-BR e pode ir direto para a tela. O
`AsaasApiError` classifica:

| HTTP | Classe | Vira, para o seu cliente |
|---|---|---|
| 400–499 (exceto 401/403/429) | `isClientError` — dado recusado (cartão, CPF, valor) | **402 `CARD_DECLINED`** com a `description` |
| 0 (rede/timeout), 429, 5xx | `isTransient` | **503 `BILLING_UNAVAILABLE`** |
| 401/403 | `isAuthError` — a SUA chave | **500** (não culpe o cartão do cliente) |

Ver `src/billing/map-asaas-error.ts`.
