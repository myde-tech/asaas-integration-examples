# Integração com o Asaas — exemplos

Exemplos funcionais de como integrar com o [Asaas](https://www.asaas.com) (API v3):
**assinaturas recorrentes no cartão com teste grátis**, **cobranças avulsas**
(PIX, boleto, cartão e "o cliente escolhe"), **webhook idempotente**,
**reconciliação** de webhook perdido e **régua de inadimplência**.

O código é extraído (e generalizado) da integração que roda em produção no
Ominia. Os comentários explicam o PORQUÊ de cada decisão, inclusive os erros
que já custaram caro. Serve de referência para gente e para IA: leia os docs,
copie os padrões, adapte o domínio.

Stack: NestJS 11 + Fastify 5, Drizzle + PostgreSQL 16, Zod, Vitest, Bun.
Nada do que importa depende do NestJS: o cliente HTTP, as datas e o
`applyPayment` são TypeScript simples e portam para qualquer framework.

## Por onde começar

| Quero… | Leia | Código |
|---|---|---|
| Entender o modelo do Asaas | [docs/01-conceitos.md](docs/01-conceitos.md) | `src/asaas/` |
| Cobrar mensalidade/anuidade no cartão | [docs/02-assinaturas.md](docs/02-assinaturas.md) | `src/subscriptions/` |
| Cobrar uma vez (PIX, boleto, cartão) | [docs/03-pagamentos-avulsos.md](docs/03-pagamentos-avulsos.md) | `src/payments/` |
| Receber o webhook do jeito certo | [docs/04-webhook.md](docs/04-webhook.md) | `src/webhooks/` |
| Não perder pagamento / suspender inadimplente | [docs/05-reconciliacao-e-inadimplencia.md](docs/05-reconciliacao-e-inadimplencia.md) | `src/jobs/` |
| Ver a lista de armadilhas | [docs/06-armadilhas.md](docs/06-armadilhas.md) | — |
| (IA) Regras curtas e mapa do repo | [AGENTS.md](AGENTS.md) | — |

## Rodando

```bash
cp .env.example .env          # preencha ASAAS_API_KEY (SANDBOX) e ASAAS_WEBHOOK_TOKEN
docker compose up -d          # Postgres em localhost:5434
bun install
bun run db:migrate
bun dev                       # http://localhost:3010/api
```

- Sem `ASAAS_API_KEY` a API sobe com a cobrança **desligada** (rotas de escrita
  e webhook respondem 503). Útil para ler o código e rodar os testes.
- Chave do sandbox: crie uma conta em `sandbox.asaas.com` → Integrações → Chave de API.
- Chamadas prontas em [`requests.http`](requests.http) (VS Code REST Client /
  JetBrains HTTP), incluindo os cartões de teste do sandbox.
- Para o Asaas entregar webhooks na sua máquina: `cloudflared tunnel --url http://localhost:3010`
  e cadastre `https://<túnel>/api/webhooks/asaas` no painel (ver [docs/04-webhook.md](docs/04-webhook.md)).
- Payloads de webhook para simular sem o Asaas: [`fixtures/webhooks/`](fixtures/webhooks/).

```bash
bun run test        # Vitest: cliente, erros, webhook (idempotência e transições), datas, env
bun run typecheck
```

## Estrutura

```
src/
  env.ts                       config + fail-fast (chave sem token de webhook não sobe)
  main.ts                      Fastify com trustProxy: 1 (remoteIp correto atrás de proxy)
  asaas/
    asaas.client.ts            cliente HTTP: host por ambiente, timeouts, erro tipado, nunca loga body
    asaas-api.error.ts         isClientError / isTransient / isAuthError / isRateLimited
    asaas.types.ts             tipos da API v3 (customer, payment, subscription, PIX, webhook)
  billing/
    dates.util.ts              "hoje" em SP, soma de dias/meses, centavos ↔ reais
    map-asaas-error.ts         erro do Asaas → 402 / 503 / 500
    plans.ts                   catálogo estático de planos (preço + dias de teste)
    invoices.repository.ts     faturas: transições com UPDATE condicional, claims
    fulfillment.service.ts     PONTO DE EXTENSÃO: "o que entregar quando o dinheiro entra"
  customers/                   customer no Asaas + tokenização do cartão
  subscriptions/               checkout, troca de plano, troca de cartão, cancelamento, gate de acesso
  payments/                    cobrança avulsa, QR do PIX, "já paguei", faturas de uso
  webhooks/                    controller (token, 200 sempre) + service (applyPayment) + reprocesso
  jobs/                        inadimplência (hora em hora), reconciliação (diária), cobrança de faturas de uso
  db/schema.ts                 customers, subscriptions, invoices, webhook_events
test/                          Vitest com repositórios em memória (sem banco)
fixtures/webhooks/             payloads de exemplo
```

## Avisos

- **As rotas de exemplo não têm autenticação** e recebem o `accountId` na URL.
  No seu projeto o `accountId` vem da sessão; a rota de eventos de webhook é
  só para administrador.
- Exemplos, não biblioteca: copie e adapte. Confira na documentação oficial do
  Asaas (docs.asaas.com) os limites da sua conta (valor mínimo, cota da chave,
  tarifas).
