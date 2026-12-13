/**
 * Retry policy shared by the indexer and the relayer.
 *
 * Only transient failures are retried: network errors, RPC overload and a
 * stale sequence number. A contract error (the treasury said "no") is final:
 * retrying it would just repeat the same rejection, so it is surfaced at once.
 */
export class PermanentError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = "PermanentError";
  }
}

const TRANSIENT_PATTERNS = [
  /ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed/i,
  /timeout|timed out/i,
  /TRY_AGAIN_LATER/,
  /tx_bad_seq|txBadSeq/i,
  /\b(502|503|504|429)\b/,
];

export function isTransient(err: unknown): boolean {
  if (err instanceof PermanentError) return false;
  const text = err instanceof Error ? `${err.message} ${(err as { code?: string }).code ?? ""}` : String(err);
  return TRANSIENT_PATTERNS.some((p) => p.test(text));
}

export type RetryOptions = {
  attempts?: number;
  baseMs?: number;
  maxMs?: number;
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
  sleep?: (ms: number) => Promise<void>;
};

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Exponential backoff with full jitter. */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const attempts = opts.attempts ?? 6;
  const baseMs = opts.baseMs ?? 500;
  const maxMs = opts.maxMs ?? 15_000;
  const sleep = opts.sleep ?? defaultSleep;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!isTransient(error) || attempt === attempts) throw error;
      const ceiling = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
      const delayMs = Math.round(Math.random() * ceiling);
      opts.onRetry?.({ attempt, delayMs, error });
      await sleep(delayMs);
    }
  }
  throw lastError;
}
