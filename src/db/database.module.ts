import { Global, Module } from "@nestjs/common";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { env } from "../env";
import * as schema from "./schema";

export const DRIZZLE_DB = Symbol("DRIZZLE_DB");

export const createDb = (url: string) =>
  drizzle(postgres(url, { max: 10 }), { schema });

export type Db = ReturnType<typeof createDb>;

@Global()
@Module({
  exports: [DRIZZLE_DB],
  providers: [{ provide: DRIZZLE_DB, useFactory: () => createDb(env.DATABASE_URL) }],
})
export class DatabaseModule {}
