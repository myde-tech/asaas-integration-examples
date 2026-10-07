# 06 — Armadilhas

Cada item é um erro que alguém já cometeu (ou quase). O código deste repo
evita todos; o arquivo indicado mostra como.

## Dinheiro e datas

- **Ponto flutuante.** `9.99 * 100 = 998.9999…`. Guarde centavos inteiros,
  converta na borda com `Math.round` (`toCents`/`toReais`, `src/billing/dates.util.ts`).
- **"Hoje" em UTC.** Às 22h em São Paulo, `new Date().toISOString().slice(0, 10)`
  já é amanhã: o trial ganha um dia, o vencimento escorrega. Use `todayIso()`
  (Intl com `America/Sao_Paulo`).
- **Fim do mês.** 31/01 + 1 mês = 28/02, não 03/03 (`addMonths`).
- **Período andando para trás.** Pagar hoje a mensalidade de dois meses atrás
  não pode recuar o período vigente (`advancePeriod` só avança).

## Cartão

- **Tokenize antes de criar a assinatura.** Recusa na tokenização = nada
  criado no Asaas. Na ordem inversa sobra assinatura órfã.
- **Nunca logue o body** de chamadas ao Asaas, nem anexe o payload ao erro: o
  filtro de exceção loga `err` em 5xx e grava PAN/CVV. O logger daqui tem
  `redact` como cinto de segurança (`src/app.module.ts`) — não como licença.
- **Token cifrado** no banco (AES-256-GCM). O token cobra o cartão sem CVV.
- **`remoteIp` errado.** Atrás de ALB/Nginx/Cloudflare, sem `trustProxy` todo
  comprador tem o IP do proxy. Com `trustProxy: true` o Fastify pega a 1ª
  entrada do `X-Forwarded-For`, que o cliente forja. Use `1` (um salto).
- **Recusa ≠ indisponibilidade ≠ credencial.** 4xx → "cartão recusado" (402);
  rede/429/5xx → "tente mais tarde" (503); 401/403 → erro seu (500). Tratar
  tudo como recusa faz o cliente trocar de cartão à toa (`map-asaas-error.ts`).
- **429 não é recusa de cartão.** A cota é da chave; trate como transitório.

## Webhook

- **Responder 500 quando o processamento falha.** Depois de 15 falhas seguidas
  o Asaas interrompe a fila; parada por mais de 14 dias, perde eventos. Grave
  o erro no evento, responda 200, reprocesse.
- **Chamar a API do Asaas dentro do webhook.** O Asaas espera 10 s; um
  timeout de 15 s seu vira falha de entrega.
- **Confiar no "pago" uma vez só.** `CONFIRMED` e `RECEIVED` chegam os dois
  (cartão: com ~30 dias de diferença). Transição condicional (`markPaid`).
- **Amarrar o efeito à transição.** "Se `markPaid` devolveu true, entregue":
  se a entrega falhar, o reprocesso nunca mais entrega. Claim próprio do efeito.
- **Comparar token com `===`.** Use `timingSafeEqual`.
- **Webhook sem token configurado.** Fail-open: qualquer um marca fatura como
  paga. Por isso a API não sobe com chave e sem token (`src/env.ts`).
- **Fatura não encontrada porque o webhook chegou primeiro.** O cartão
  confirma dentro do `POST /payments`; mande `externalReference = id da fatura`.

## Estado

- **Dois caminhos de transição.** "Pago pela resposta da API" e "pago pelo
  webhook" escritos separadamente divergem. Um `applyPayment` só.
- **Reativar com dívida pendente.** Pagar uma de duas mensalidades vencidas
  não pode voltar a ACTIVE (`hasOverdueDebt`).
- **Ressuscitar cancelada.** Pagamento atrasado de ciclo antigo não reativa CANCELED.
- **Avulsa vencida como inadimplência.** Cliente que gerou um PIX e não pagou
  desistiu da compra; não suspenda a conta por isso.
- **Esquecer a reconciliação.** Sem ela, um webhook perdido = cliente que pagou
  e ficou suspenso.

## Asaas

- **Atualizar é `PUT`** (customer e assinatura).
- **`updatePendingPayments`.** Sem ele, valor e cartão novos só valem para a
  próxima cobrança gerada; a pendente (ex.: a que falhou no cartão antigo) não muda.
- **Customer duplicado.** Um por cliente; guarde o `cus_…`.
- **Valor mínimo por cobrança.** Confira o da sua conta; aqui, R$ 5.
- **Sandbox ≠ produção**: hosts, chaves, webhooks e customers separados. Default
  de ambiente seguro: `production` só com `STAGE=prod`.
- **Cota por chave.** Jobs de varredura sequenciais e com pausa.

## Banco e concorrência

- **Duas instâncias rodando o mesmo job.** Use o próprio UPDATE como trava
  (`… WHERE status = 'PAST_DUE' … RETURNING`) ou `FOR UPDATE SKIP LOCKED`.
- **SQL cru devolve timestamp como string** (Drizzle/postgres.js): normalize
  com `new Date()` antes de reescrever numa coluna `timestamp`. E um `Date`
  passado como parâmetro de SQL cru precisa de `.toISOString()` + `::timestamptz`.
