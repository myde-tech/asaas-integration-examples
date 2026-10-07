/**
 * Rate limit de janela fixa EM MEMÓRIA, por chave (aqui, o IP).
 *
 * Com N instâncias da API o teto efetivo é N× o configurado — serve para
 * conter abuso, não para cobrar cota. O relógio entra por parâmetro para o
 * teste não depender de tempo real.
 */
export interface RateLimitVerdict {
  ok: boolean;
  retryAfterSeconds: number;
}

export class FixedWindowRateLimiter {
  private readonly buckets = new Map<
    string,
    { tokens: number; windowStart: number }
  >();

  constructor(private readonly windowMs = 60_000) {}

  take(key: string, limit: number, now: number): RateLimitVerdict {
    const bucket = this.buckets.get(key);
    if (!bucket || now - bucket.windowStart >= this.windowMs) {
      this.buckets.set(key, { tokens: limit - 1, windowStart: now });
      return { ok: true, retryAfterSeconds: 0 };
    }
    if (bucket.tokens > 0) {
      bucket.tokens -= 1;
      return { ok: true, retryAfterSeconds: 0 };
    }
    return {
      ok: false,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((this.windowMs - (now - bucket.windowStart)) / 1000)
      ),
    };
  }

  /** Descarta janelas vencidas (senão o Map cresce para sempre). */
  sweep(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.windowStart >= this.windowMs) {
        this.buckets.delete(key);
      }
    }
  }
}
