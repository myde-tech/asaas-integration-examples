# Guia para agentes de IA

Este repositório é **referência**: exemplos de integração com a API v3 do
Asaas. Se você está aqui para implementar Asaas em OUTRO projeto, leia este
arquivo inteiro, depois o doc do assunto em `docs/`, e porte os padrões, não o
NestJS.

## Regras não negociáveis (cada uma já causou incidente em produção)

1. **Dinheiro em centavos inteiros.** O Asaas recebe/devolve reais como número
   (`99.9`); converta só na borda com `toReais`/`toCents` (`src/billing/dates.util.ts`).
2. **Datas `YYYY-MM-DD` no fuso America/Sao_Paulo.** Nunca `new Date().toISOString().slice(0,10)`:
   à noite em SP ele já é o dia seguinte. Use `todayIso()`.
3. **Cartão: tokenize antes de criar a assinatura**, guarde o token CIFRADO, nunca
   guarde PAN/CVV, **nunca logue body** de request ao Asaas nem anexe payload a erro.
4. **`remoteIp` = IP do comprador.** Atrás de proxy: `trustProxy: 1` (nunca `true`).
5. **Webhook: autentique o header `asaas-access-token` com `timingSafeEqual` e
   responda 200 sempre que autenticado**, mesmo se o processamento falhar (grave
   o erro no evento e reprocesse). O Asaas interrompe a fila após 15 falhas
   seguidas e espera no máximo 10 s pela resposta — não chame a API do Asaas
   dentro do webhook.
6. **Idempotência em 3 camadas**: id do evento UNIQUE; transição de fatura só
   de PENDING/OVERDUE (`CONFIRMED` e `RECEIVED` chegam os dois); o efeito
   (entregar produto, liberar crédito) com claim próprio.
7. **Uma única porta de transição por pagamento** (`AsaasWebhookService.applyPayment`):
   webhook, "já paguei", reconciliação e cobrança aprovada na hora passam por ela.
8. **`externalReference` = id da SUA fatura** em toda cobrança que você criar
   (o webhook pode chegar antes de você gravar o `payment.id`).
9. **Webhook se perde.** Tenha o "já paguei" (`verify`) e uma reconciliação
   diária que relê as cobranças no Asaas.
10. **Chave sem token de webhook = não sobe** (`src/env.ts`). Sem chave = cobrança
    desligada, app sobe.
11. **Atualização de customer e de assinatura é `PUT`**; trocar valor/cartão só
    afeta cobranças futuras, a menos que `updatePendingPayments: true`.

## Mapa

| Assunto | Doc | Código-chave |
|---|---|---|
| Conceitos, status, eventos | `docs/01-conceitos.md` | `src/asaas/asaas.types.ts` |
| Assinatura (checkout, trial, troca, cancelamento) | `docs/02-assinaturas.md` | `src/subscriptions/subscriptions.service.ts` |
| Avulsa (PIX, boleto, cartão, UNDEFINED) | `docs/03-pagamentos-avulsos.md` | `src/payments/payments.service.ts` |
| Webhook | `docs/04-webhook.md` | `src/webhooks/asaas-webhook.service.ts`, `asaas-webhook.controller.ts` |
| Reconciliação, inadimplência, faturas de uso | `docs/05-reconciliacao-e-inadimplencia.md` | `src/jobs/*.ts` |
| Armadilhas | `docs/06-armadilhas.md` | — |

## Ao portar

- Troque `accountId` pelo id do seu cliente/tenant/usuário.
- `src/billing/fulfillment.service.ts` é onde entra a sua regra ("o que liberar
  quando o dinheiro entra").
- `SubscriptionsService.access()` é o gate: PAST_DUE ainda opera (carência),
  SUSPENDED/CANCELED não.
- Os testes em `test/asaas-webhook.service.test.ts` descrevem o comportamento
  esperado em cenários reais; use-os como especificação.

## Comandos

`bun run test` · `bun run typecheck` · `bun run db:generate` (após mudar o schema) · `bun run db:migrate` · `bun dev`
