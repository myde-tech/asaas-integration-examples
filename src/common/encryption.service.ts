import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";

export const ENCRYPTION_KEY = Symbol("ENCRYPTION_KEY");

/**
 * AES-256-GCM para o token do cartão. O token do Asaas não é o PAN, mas
 * cobra o cartão do cliente sem CVV: um vazamento do banco não pode entregá-lo
 * em claro. Formato: `iv:authTag:ciphertext`, cada parte em base64.
 */
@Injectable()
export class EncryptionService {
  private readonly key: Buffer;

  constructor(@Inject(ENCRYPTION_KEY) hexKey: string) {
    this.key = Buffer.from(hexKey, "hex");
    if (this.key.length !== 32) {
      throw new Error("ENCRYPTION_KEY precisa de 32 bytes (64 hex)");
    }
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const encrypted = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
    ]);
    return [
      iv.toString("base64"),
      cipher.getAuthTag().toString("base64"),
      encrypted.toString("base64"),
    ].join(":");
  }

  decrypt(value: string): string {
    const [iv, tag, data] = value.split(":");
    if (!(iv && tag && data)) {
      throw new Error("Formato cifrado inválido");
    }
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.key,
      Buffer.from(iv, "base64")
    );
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(data, "base64")),
      decipher.final(),
    ]).toString("utf8");
  }
}
