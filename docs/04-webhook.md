# 04 — Webhook

Código: `src/webhooks/asaas-webhook.controller.ts`, `src/webhooks/asaas-webhook.service.ts`.

## Configuração no painel do Asaas (passo manual)

Integrações → Webhooks → novo webhook:

- **URL**: `https://<sua-api>/api/webhooks/asaas`
- **Token de autenticação**: um segredo longo e aleatório (`openssl rand -hex 32`).
  É o mesmo valor de `ASAAS_WEBHOOK_TOKEN`. O Asaas o envia no header
  **`asaas-access-token`** em toda entrega.
- **Eventos**: os de cobrança (`PAYMENT_*`).
- **Tipo de envio**: sequencial (preserva a ordem dos eventos). O não
  sequencial entrega em paralelo, sem garantia de ordem — o código aguenta os
  dois, mas sequencial é mais fácil de depurar.
- Repita no sandbox e na produção (são configurações separadas).

## O contrato com o Asaas

| Fato (documentação do Asaas) | Consequência no código |
|---|---|
| Só HTTP **200** conta como entregue | responder 200 sempre que autenticado |
| **15 falhas seguidas interrompem a fila**; eventos da fila parada por **mais de 14 dias** são apagados | erro de processamento NUNCA vira não-200; ele fica na linha do evento |
| Espera a resposta por no máximo **10 s** | nada de chamar a API do Asaas dentro do webhook |
| Entrega **"pelo menos uma vez"**: o mesmo evento pode chegar de novo, com o mesmo `id` | `asaas_event_id` UNIQUE |

## O fluxo

```
POST /api/webhooks/asaas
  ├─ cobrança desligada (sem chave/token)          → 503
  ├─ rate limit por IP estourado                   → 429 (o Asaas re-tenta)
  ├─ asaas-access-token ≠ esperado (timingSafeEqual) → 401
  └─ ingest(payload)                               → 200 { received, duplicate }
        ├─ INSERT webhook_events ON CONFLICT (asaas_event_id) DO NOTHING
        │     └─ já existia → duplicate: true, nada roda
        └─ run → applyPayment(event, payment)
              ├─ ok    → status PROCESSED | SKIPPED
              └─ throw → status FAILED + error   (e mesmo assim 200)
```

`POST /api/webhook-events/:id/reprocess` roda o mesmo `applyPayment` de novo
sobre o payload gravado. É seguro reprocessar qualquer evento.

## `applyPayment` — a única porta de transição

Usado por: webhook, "já paguei" (`verify`), reconciliação diária e cobrança
por cartão aprovada na hora.

1. **Resolve** a cobrança: fatura por `asaas_payment_id` → por
   `externalReference` (UUID da fatura) → assinatura por `payment.subscription`.
   Nada encontrado = cobrança criada fora deste sistema → `SKIPPED`.
2. **Ramo por evento**:

| Evento | Fatura | Assinatura |
|---|---|---|
| `PAYMENT_CREATED` / `UPDATED` (da assinatura) | cria/atualiza a SUBSCRIPTION | — |
| `CONFIRMED` / `RECEIVED` / `RECEIVED_IN_CASH` | → PAID (só de PENDING/OVERDUE); cria se o CREATED se perdeu | período avança (só para frente); PAST_DUE/SUSPENDED/TRIALING → ACTIVE **se não sobrou outra dívida vencida**; CANCELED não volta |
| — idem, fatura ONE_OFF | → PAID | — ; `fulfill` uma vez |
| `OVERDUE` | → OVERDUE (só de PENDING) | SUBSCRIPTION/USAGE: ACTIVE/TRIALING → PAST_DUE (`past_due_since = dueDate`). ONE_OFF vencida não é inadimplência |
| `DELETED` | não paga → CANCELED | — |
| `REFUNDED` / `CHARGEBACK_REQUESTED` | → REFUNDED | ONE_OFF entregue: `revoke` |
| outros | — | `SKIPPED` |

## Idempotência em três camadas

1. **Evento**: `webhook_events.asaas_event_id` UNIQUE descarta a reentrega.
2. **Fatura**: `markPaid` é `UPDATE … WHERE status IN ('PENDING','OVERDUE')`.
   `CONFIRMED` e depois `RECEIVED` são eventos DIFERENTES (ids diferentes) da
   mesma cobrança — a camada 1 não segura; esta segura.
3. **Efeito**: `claimFulfillment` é `UPDATE … SET fulfilled_at = now() WHERE
   fulfilled_at IS NULL`. Separado do `markPaid` de propósito: se a entrega
   falhar depois do PAID, o reprocesso ainda consegue entregar (o `markPaid`
   devolveria "já paga" e, se a entrega dependesse dele, nunca mais rodaria).

Testes que provam cada camada: `test/asaas-webhook.service.test.ts`.

## Segurança

- Token em comparação de tempo constante (`timingSafeEqual`). `===` vaza, pelo
  tempo de resposta, quantos caracteres do início estão certos.
- Opcional e complementar: restringir o endpoint aos IPs oficiais do Asaas
  (a documentação publica a lista; o sandbox usa outros).
- O payload tem dados de pagamento dos clientes: a tela de eventos é só para
  administrador.
- `ASAAS_API_KEY` sem `ASAAS_WEBHOOK_TOKEN` → a API não sobe. Sem o token,
  qualquer um que descobrisse a URL marcaria fatura como paga.

## Testando localmente

```bash
cloudflared tunnel --url http://localhost:3010     # cadastre a URL do túnel no painel do sandbox
# ou simule sem o Asaas:
curl -X POST localhost:3010/api/webhooks/asaas -H 'content-type: application/json' \
  -H "asaas-access-token: $ASAAS_WEBHOOK_TOKEN" -d @fixtures/webhooks/payment-confirmed-subscription.json
```
