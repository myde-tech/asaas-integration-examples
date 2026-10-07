import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { Logger } from "nestjs-pino";

import { AppModule } from "./app.module";
import { env } from "./env";

const bootstrap = async () => {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    // trustProxy: 1 — a API vive atrás de UM proxy (ALB, Nginx, Cloudflare…),
    // que anexa o IP do cliente ao `X-Forwarded-For`. Sem isto `request.ip`
    // é o IP do proxy, e o `remoteIp` que o Asaas exige na tokenização e na
    // cobrança por cartão sai errado (o antifraude vê todo mundo no mesmo IP).
    // É `1` e não `true`: com `true` o Fastify pega a PRIMEIRA entrada do
    // header, que o cliente forja; com `1` pega a que o proxy escreveu.
    // Sem proxy nenhum (dev local), `1` é inofensivo.
    new FastifyAdapter({ trustProxy: 1 }),
    { bufferLogs: true }
  );
  app.useLogger(app.get(Logger));
  app.setGlobalPrefix("api");
  app.enableShutdownHooks();
  await app.listen(env.PORT, "0.0.0.0");
  app
    .get(Logger)
    .log(
      `API em http://localhost:${env.PORT}/api — Asaas ${
        env.BILLING_ENABLED ? `LIGADO (${env.ASAAS_ENV})` : "DESLIGADO (sem ASAAS_API_KEY)"
      }`
    );
};

void bootstrap();
