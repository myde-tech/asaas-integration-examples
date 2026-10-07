# 03 — Cobranças avulsas

Código: `src/payments/payments.service.ts` (`createOneOff`, `invoicePix`, `verify`).

## O padrão (vale para toda cobrança que VOCÊ cria)

```
1. cria a fatura LOCAL (PENDING)                       ← existe antes do Asaas
2. POST /payments { customer, billingType, value, dueDate,
                    externalReference: <id da fatura>, description }
   └─ falhou? fatura → CANCELED + last_error; responde 402/503
3. grava payment.id na fatura (attachPayment)
4. veio paga na hora (cartão)? → applyPayment("PAYMENT_CONFIRMED", payment)
   └─ o MESMO caminho do webhook; o webhook que chega depois é no-op
```

Por que nessa ordem: o `externalReference` liga a cobrança à fatura mesmo se
o webhook chegar entre os passos 2 e 3; e ter um caminho só de transição
(passo 4) evita que "pago pela API" e "pago pelo webhook" divirjam.

## Por forma de pagamento

### PIX

```
POST /payments { billingType: "PIX", dueDate: hoje + 1, ... }
GET  /payments/{id}/pixQrCode → { encodedImage, payload, expirationDate }
```

- `encodedImage` é PNG em base64: `<img src="data:image/png;base64,${encodedImage}">`.
- `payload` é o "copia e cola".
- Guarde o QR na fatura (cache) e devolva-o enquanto não expirar
  (`invoicePix`). A confirmação chega pelo webhook `PAYMENT_RECEIVED`; na tela,
  faça polling da SUA fatura (no Ominia: a cada 4 s, fecha sozinho quando vira PAGA).

### Boleto

```
POST /payments { billingType: "BOLETO", dueDate: hoje + 3, ... }
→ bankSlipUrl (PDF)
GET  /payments/{id}/identificationField → { identificationField, barCode, nossoNumero }
```

Boleto compensa em dias úteis: o `PAYMENT_RECEIVED` chega depois.

### Cartão

```
cartão novo:  POST /creditCard/tokenize → token
cartão salvo: decifra o token guardado na assinatura
POST /payments { billingType: "CREDIT_CARD", creditCardToken, remoteIp, dueDate: hoje }
→ status CONFIRMED na resposta (ou erro 400 → 402 CARD_DECLINED)
```

### `UNDEFINED` (o cliente escolhe)

```
POST /payments { billingType: "UNDEFINED", dueDate: hoje + 5, ... }
→ invoiceUrl: página do Asaas onde o cliente paga por PIX, boleto ou cartão
```

Ótimo como plano B: "seu cartão foi recusado, pague por aqui".

## Valor mínimo

O Asaas tem valor mínimo por cobrança e a tarifa come cobranças pequenas.
Este repo recusa abaixo de **R$ 5** (`MIN_CHARGE_CENTS`) — o valor usado em
produção no Ominia. **Confira o mínimo da sua conta.** Para faturas de uso
geradas pelo sistema, abaixo do mínimo a fatura nasce PAGA com
`metadata.waived = true` (registro de "nada a cobrar este mês").

## "Já paguei, verificar"

`POST /payments/:accountId/verify` relê no Asaas cada fatura em aberto
(`GET /payments/{id}`) e as cobranças da assinatura
(`GET /payments?subscription=…`) e aplica o estado pelo `applyPayment`.
É o conserto para webhook perdido; a reconciliação diária usa o mesmo código.

## Entregar o que foi comprado

Quando uma fatura `ONE_OFF` é paga, o webhook chama
`FulfillmentService.fulfill(invoice)` — **o ponto de extensão** do exemplo
(liberar produto, creditar saldo, emitir nota). Garantias:

- roda **uma vez** por fatura (claim `fulfilled_at`), mesmo com `CONFIRMED` +
  `RECEIVED`, entregas repetidas e reprocesso;
- se lançar, o claim é devolvido e o evento fica `FAILED`: o reprocesso
  entrega depois;
- estorno (`PAYMENT_REFUNDED`/`PAYMENT_CHARGEBACK_REQUESTED`) chama `revoke`.
