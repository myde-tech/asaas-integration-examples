# 05 — Reconciliação, inadimplência e faturas de uso

Código: `src/jobs/`. Os três jobs são **no-op com a cobrança desligada** e
usam UPDATE condicional / `FOR UPDATE SKIP LOCKED` como trava entre
instâncias — sem advisory lock, sem Redis.

## Reconciliação (diária) — webhook perdido existe

`ReconciliationScheduler`, 04:30 UTC (01:30 em SP).

Webhook se perde: fila interrompida por mais de 14 dias, deploy fora do ar,
bug que deixou o evento `FAILED` sem ninguém reprocessar. A rede de segurança:
para toda conta com assinatura viva, roda o mesmo `verify` do botão "já paguei"
— relê no Asaas as faturas em aberto e as cobranças da assinatura e aplica pelo
`applyPayment`. Idempotente: só transiciona o que ainda não transicionou.

**Sequencial, com 250 ms entre contas.** A cota do Asaas é por chave; a
reconciliação nunca pode ser o motivo de um checkout falhar por rate limit.

## Inadimplência (de hora em hora) — o Asaas não faz isto por você

`DunningScheduler`. O Asaas só avisa "venceu" (`PAYMENT_OVERDUE`). Quanto
tempo de carência dar e o que bloquear é regra sua. A deste repo (a mesma do
Ominia):

| Quando | O quê |
|---|---|
| `PAYMENT_OVERDUE` de mensalidade ou fatura de uso | ACTIVE/TRIALING → **PAST_DUE**, `past_due_since = dueDate` (webhook) |
| PAST_DUE há 3 dias | lembrete, uma vez (`dunning_reminder_sent_at`) |
| PAST_DUE há 7 dias | → **SUSPENDED** |
| `cancel_at` chegou | → **CANCELED** |
| pagou tudo o que estava vencido | → ACTIVE (webhook) |

O que "SUSPENDED" bloqueia é decisão de produto. No Ominia: o atendente perde
o acesso (402 em toda rota, exceto `/me` e `/billing/*`, por onde o
administrador paga), mas as mensagens que chegam continuam sendo gravadas —
nada se perde, só para de operar. O login cai numa tela de regularização com
as faturas em aberto, o botão "Pagar" (PIX/link) e "Já paguei, verificar".

Cuidados ao bloquear:

- **Não falhe jobs de forma irreversível** por conta suspensa (envios em
  fila, timers): deixe-os parados e retome na reativação.
- **Cache curto no gate** (o Ominia usa 60 s) e invalidação ao mudar o status.
- **Suspensão manual** (pelo suporte) deve ser um flag separado que o
  pagamento NÃO desfaz.

## Faturas de uso (a cada 5 min) — cobrar o que o SEU sistema calcula

`ChargePendingScheduler` + `PaymentsService.chargeUsageInvoice`.

Para cobranças que não são a mensalidade: consumo do mês, excedente de
franquia. **Gerar e cobrar são fases separadas** — o fechamento do mês cria a
fatura `USAGE` PENDING (uma por conta e período: no Ominia, um índice único
parcial `(tenant_id, period_start) WHERE kind = 'CONSUMPTION'` com
`ON CONFLICT DO NOTHING` torna a geração idempotente), e o job cobra. Uma
indisponibilidade do Asaas no dia do fechamento não impede a fatura de existir.

```
claim: UPDATE invoices SET attempts = attempts + 1
       WHERE id = (SELECT id … kind='USAGE' AND status='PENDING'
                   AND asaas_payment_id IS NULL AND attempts < 5
                   ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING id
```

O claim é a trava entre instâncias **e** a contagem de tentativas.

| Resultado da cobrança no cartão salvo | Ação |
|---|---|
| aprovado | `attachPayment` + `applyPayment("PAYMENT_CONFIRMED")` |
| **recusado** (4xx) ou sem cartão | cobrança `UNDEFINED` com 5 dias de prazo; avise o cliente com o `invoiceUrl` |
| transitório (rede, 429, 5xx) ou chave inválida | só `last_error`; tenta na próxima rodada (o problema não é o cartão) |
| conta sem customer | `last_error`; nada é cobrado |

Abaixo do valor mínimo a fatura nasce PAGA com `metadata.waived` (ver [03](03-pagamentos-avulsos.md)).
