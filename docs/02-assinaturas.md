# 02 — Assinaturas no cartão

Código: `src/subscriptions/subscriptions.service.ts`, `src/customers/customers.service.ts`.

## Checkout (com teste grátis)

```
1. ensureCustomer   POST /customers  (ou PUT /customers/{id} se já existe)
2. tokenize         POST /creditCard/tokenize  { creditCard, creditCardHolderInfo, customer, remoteIp }
3. createSubscription POST /subscriptions {
     customer, billingType: "CREDIT_CARD", creditCardToken,
     cycle: "MONTHLY" | "YEARLY", value: 99.00,
     nextDueDate: hoje + trialDays,          ← o "teste grátis"
     externalReference: accountId, remoteIp
   }
4. grava a linha local: status TRIALING (ou ACTIVE se trialDays = 0),
   asaas_subscription_id, token CIFRADO, últimos 4 dígitos, bandeira
```

- **A ordem importa.** A falha mais provável (cartão recusado) acontece na
  tokenização, ANTES de existir assinatura no Asaas — não sobra nada órfão.
- **Trial = `nextDueDate` no futuro.** O Asaas só gera a 1ª cobrança nessa data.
  Não existe "campo de trial". Com `trialDays = 0`, `nextDueDate = hoje` e o
  cartão é cobrado em seguida (chega `PAYMENT_CREATED` + `PAYMENT_CONFIRMED`).
- **Holder info vem do customer** (CPF, CEP, número, telefone, e-mail): o
  antifraude do Asaas cruza esses dados.
- **`remoteIp`** é o IP de quem está comprando, não do seu servidor.
- O que se guarda do cartão: token **cifrado** (AES-256-GCM,
  `src/common/encryption.service.ts`), `last4`, bandeira, validade. Nunca PAN/CVV.
- A resposta da sua API nunca devolve o token, nem cifrado
  (`toResponse` em `subscriptions.controller.ts`).

### O que acontece depois (tudo pelo webhook)

```
nextDueDate chega
  └─► PAYMENT_CREATED   → fatura SUBSCRIPTION criada (PENDING)
  └─► PAYMENT_CONFIRMED → fatura PAID; TRIALING/ACTIVE → ACTIVE;
                          período = [dueDate, dueDate + ciclo); nextDueDate = fim do período
  └─► (≈30 dias depois) PAYMENT_RECEIVED → no-op (a fatura já está PAID)
cartão recusado no ciclo
  └─► a cobrança fica PENDING; no vencimento: PAYMENT_OVERDUE → PAST_DUE
```

## Status local

```
TRIALING ──1º pagamento──► ACTIVE ──vencida──► PAST_DUE ──7 dias──► SUSPENDED
    ▲                         ▲                    │                    │
    │                         └────── pagou ───────┴────── pagou ───────┘
 checkout              cancelamento: cancelAt = fim do período → CANCELED
```

- O Asaas **não sabe** desse status; é seu.
- Quem muda por **pagamento**: só o `AsaasWebhookService`.
- Quem muda por **tempo**: só o `DunningScheduler` (ver [05](05-reconciliacao-e-inadimplencia.md)).
- **Gate do produto**: `SubscriptionsService.access()` — PAST_DUE ainda opera
  (carência); SUSPENDED e CANCELED não.

## Trocar de plano / ciclo

```
PUT /subscriptions/{id} { value, cycle, updatePendingPayments: true }
```

- Sem `updatePendingPayments: true`, o preço novo só vale a partir da
  PRÓXIMA cobrança gerada; a já gerada e pendente fica com o valor antigo.
- Não há proration. Se precisar cobrar a diferença, crie uma cobrança avulsa.
- Downgrade que deixaria o cliente acima do limite do plano novo: valide
  ANTES de chamar o Asaas (no Ominia, 409 `PLAN_DOWNGRADE_BLOCKED` com a lista
  do que precisa ser removido).

## Trocar o cartão

```
POST /creditCard/tokenize   (cartão novo)
PUT  /subscriptions/{id} { creditCardToken, updatePendingPayments: true }
```

`updatePendingPayments: true` faz a cobrança que falhou no cartão antigo usar o novo.

## Cancelar

```
DELETE /subscriptions/{id}     → nenhuma cobrança nova é gerada
cancel_at = fim do período já pago → o job vira CANCELED nessa data
```

O cliente usa até o fim do que pagou. Cobranças já pagas não são estornadas.
Para pausar sem cancelar: `PUT /subscriptions/{id} { status: "INACTIVE" }`
(voltar a `ACTIVE` exige informar `nextDueDate`).

## Recontratar

Assinatura CANCELED → o checkout cria outra no Asaas e sobrescreve a linha
local (uma assinatura por conta). Checkout com assinatura viva → 409
`SUBSCRIPTION_EXISTS` (use a troca de plano).
