import { Module, RequestMethod } from "@nestjs/common";
import { ScheduleModule } from "@nestjs/schedule";
import { LoggerModule } from "nestjs-pino";

import { BillingModule } from "./billing/billing.module";
import { DatabaseModule } from "./db/database.module";
import { env } from "./env";

@Module({
  imports: [
    LoggerModule.forRoot({
      // Sintaxe nova do path-to-regexp (Nest 11); o default "*" gera warning.
      forRoutes: [{ method: RequestMethod.ALL, path: "{*splat}" }],
      pinoHttp: {
        level: env.LOG_LEVEL,
        // Cinto de segurança: dado de cartão nunca vai para o log, nem por
        // engano. Não é licença para logar body de cobrança.
        redact: [
          "req.body",
          "req.headers.access_token",
          'req.headers["asaas-access-token"]',
          "*.card",
          "*.ccv",
          "*.number",
          "*.creditCard",
          "*.creditCardToken",
        ],
        ...(env.STAGE === "dev"
          ? { transport: { options: { singleLine: true }, target: "pino-pretty" } }
          : {}),
      },
    }),
    ScheduleModule.forRoot(),
    DatabaseModule,
    BillingModule,
  ],
})
export class AppModule {}
