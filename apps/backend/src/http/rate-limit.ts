/**
 * Limitador de taxa de janela fixa, em memória.
 * LIMITAÇÃO: o contador vive no processo. Com mais de uma instância da API ou reinício, cada uma
 * conta separado; para produção com várias instâncias, trocar por armazenamento compartilhado (Redis).
 */
export interface LimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Segundos até a janela reiniciar. */
  retryAfterSeconds: number;
}

interface Entry {
  count: number;
  resetAt: number;
}

export class FixedWindowLimiter {
  private readonly entries = new Map<string, Entry>();
  private readonly max: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly maxKeys: number;

  constructor(options: { max: number; windowMs: number; now?: () => number; maxKeys?: number }) {
    if (!Number.isInteger(options.max) || options.max < 1) throw new Error('max deve ser inteiro >= 1');
    if (!Number.isInteger(options.windowMs) || options.windowMs < 1) throw new Error('windowMs deve ser inteiro >= 1');
    this.max = options.max;
    this.windowMs = options.windowMs;
    this.now = options.now ?? Date.now;
    this.maxKeys = options.maxKeys ?? 50_000;
  }

  hit(key: string): LimitResult {
    const t = this.now();
    if (this.entries.size >= this.maxKeys) this.sweep(t);
    let entry = this.entries.get(key);
    if (entry === undefined || entry.resetAt <= t) {
      entry = { count: 0, resetAt: t + this.windowMs };
      this.entries.set(key, entry);
    }
    entry.count += 1;
    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - t) / 1000));
    return {
      allowed: entry.count <= this.max,
      limit: this.max,
      remaining: Math.max(0, this.max - entry.count),
      retryAfterSeconds,
    };
  }

  /** Remove janelas vencidas; se ainda estiver cheio, descarta as mais antigas. */
  private sweep(t: number): void {
    for (const [k, e] of this.entries) if (e.resetAt <= t) this.entries.delete(k);
    if (this.entries.size >= this.maxKeys) {
      const excess = this.entries.size - this.maxKeys + 1;
      let i = 0;
      for (const k of this.entries.keys()) {
        if (i++ >= excess) break;
        this.entries.delete(k);
      }
    }
  }

  get size(): number {
    return this.entries.size;
  }
}
