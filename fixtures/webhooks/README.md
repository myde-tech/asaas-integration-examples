# Payloads de webhook de exemplo

Corpos no formato que o Asaas envia para `POST /api/webhooks/asaas`, com os
campos que a integração lê (o real traz mais). Os ids são fictícios.

| Arquivo | Cenário |
|---|---|
| `payment-created-subscription.json` | A assinatura gerou a cobrança do ciclo |
| `payment-confirmed-subscription.json` | Cartão aprovado (dinheiro garantido, ainda não caiu) |
| `payment-received-subscription.json` | O dinheiro caiu na conta — chega DEPOIS do CONFIRMED, mesmo `payment.id` |
| `payment-overdue-subscription.json` | Venceu sem pagamento → PAST_DUE |
| `payment-received-pix-one-off.json` | PIX avulso pago; `externalReference` = id da fatura local |
| `payment-deleted.json` | Cobrança removida/cancelada no Asaas |
| `payment-refunded.json` | Estorno |

Para simular (troque o token pelo seu `ASAAS_WEBHOOK_TOKEN`):

```bash
curl -X POST http://localhost:3010/api/webhooks/asaas \
  -H 'content-type: application/json' \
  -H 'asaas-access-token: SEU_TOKEN' \
  -d @fixtures/webhooks/payment-confirmed-subscription.json
```

Enviar o mesmo arquivo duas vezes devolve `"duplicate": true` (o `id` do
evento é a chave de idempotência). Uma cobrança que não pertence a nenhuma
fatura/assinatura local fica `SKIPPED` em `GET /api/webhook-events`.
