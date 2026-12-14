import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { TransactionBuilder, contract, rpc, scValToNative } from "@stellar/stellar-sdk";
import type { ArtifactResolver } from "./artifacts.js";
import { now } from "./db.js";
import { toJson } from "./decode.js";
import { PermanentError, withRetry } from "./retry.js";
import type { Signer } from "./signer.js";

/** Error codes of budget-treasury. They are part of its public interface. */
export const CONTRACT_ERRORS: Record<number, string> = {
  1: "Unauthorized", 2: "SelfApproval", 3: "NotFound", 4: "InvalidAmount", 5: "BudgetExceeded",
  6: "InsufficientFunds", 7: "InvalidState", 8: "LineNotFound", 9: "BudgetBelowPaid", 10: "ChartMismatch",
  11: "QuorumLost", 12: "NoAdmins", 13: "ReceiptAlreadyUsed", 14: "ReceiptRequired", 15: "CurrencyMismatch",
  16: "TooManyMembers", 17: "AgentNotAllowed", 18: "AgentDailyCap", 19: "AgentPolicyRequired",
  20: "VaultNotAllowed", 21: "ReserveCapExceeded", 22: "YieldExceeded",
};

export function contractError(text: string): PermanentError | undefined {
  const m = /Error\(Contract, #(\d+)\)/.exec(text);
  if (!m) return undefined;
  const code = Number(m[1]);
  const name = CONTRACT_ERRORS[code] ?? `Contract#${code}`;
  return new PermanentError(`Contract rejected the call: ${name} (#${code})`, name);
}

export type OutboxRow = {
  idempotency_key: string;
  request_hash: string;
  method: string;
  contract_id: string;
  status: "pending" | "submitted" | "confirmed" | "failed";
  tx_hash: string | null;
  envelope: string | null;
  result: string | null;
  error: string | null;
  attempts: number;
};

export type Submission = {
  key: string;
  contract: string;
  method: string;
  args: Record<string, unknown>;
  signer: Signer;
};

export class IdempotencyConflict extends Error {
  constructor(key: string) {
    super(`Idempotency-Key "${key}" was already used with a different request body.`);
  }
}

/**
 * Sends contract calls exactly once per Idempotency-Key.
 *
 * Write-ahead: the signed envelope and its hash are stored *before* the first
 * send. A crash at any point leaves enough on disk to find out what happened:
 * the transaction either landed (confirm it), failed (record it), or never
 * reached the network (resend the very same envelope, so the hash, and
 * therefore the effect, can only happen once).
 */
export class Relayer {
  private clients = new Map<string, contract.Client>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly server: rpc.Server,
    private readonly resolver: ArtifactResolver,
    private readonly network: { rpcUrl: string; networkPassphrase: string },
    private readonly log: (msg: string, extra?: object) => void = () => {},
  ) {}

  /**
   * The contract interface is read from the network, keyed by WASM hash.
   * After an upgrade the artifact carries a new hash, so the next call loads
   * the new interface (new methods, new action variants) with no restart.
   */
  private async client(contractName: string, signer: Signer): Promise<contract.Client> {
    const ref = this.resolver.get(contractName);
    const cacheKey = `${ref.contractId}:${ref.wasmHash}:${signer.publicKey}`;
    let c = this.clients.get(cacheKey);
    if (!c) {
      c = await withRetry(() =>
        contract.Client.from({
          contractId: ref.contractId,
          rpcUrl: this.network.rpcUrl,
          networkPassphrase: this.network.networkPassphrase,
          publicKey: signer.publicKey,
          signTransaction: signer.signTransaction,
        }),
      );
      this.clients.set(cacheKey, c);
    }
    return c;
  }

  invalidate(): void {
    this.clients.clear();
  }

  /** Read-only call: simulated, never signed or sent. Retried on transient RPC errors. */
  async read<T>(contractName: string, method: string, args: Record<string, unknown>, signer: Signer): Promise<T> {
    const c = (await this.client(contractName, signer)) as unknown as Record<
      string,
      (args: Record<string, unknown>) => Promise<contract.AssembledTransaction<T>>
    >;
    if (typeof c[method] !== "function") {
      throw new PermanentError(`Contract ${contractName} has no method "${method}" in its current version.`, "UnknownMethod");
    }
    const tx = await withRetry(() => c[method](args));
    const sim = tx.simulation;
    if (sim && rpc.Api.isSimulationError(sim)) {
      throw contractError(sim.error) ?? new PermanentError(`Simulation failed: ${sim.error}`, "SimulationFailed");
    }
    return tx.result as T;
  }

  private row(key: string): OutboxRow | undefined {
    return this.db.prepare("SELECT * FROM outbox WHERE idempotency_key = ?").get(key) as OutboxRow | undefined;
  }

  private update(key: string, fields: Partial<OutboxRow>): void {
    const cols = Object.keys(fields);
    this.db
      .prepare(`UPDATE outbox SET ${cols.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE idempotency_key = ?`)
      .run(...cols.map((c) => (fields as Record<string, string | number | null>)[c]), now(), key);
  }

  static requestHash(s: Pick<Submission, "contract" | "method" | "args"> & { signer: { publicKey: string } }): string {
    const body = JSON.stringify(toJson({ c: s.contract, m: s.method, a: s.args, s: s.signer.publicKey }));
    return createHash("sha256").update(body).digest("hex");
  }

  async submit(s: Submission): Promise<OutboxRow> {
    const requestHash = Relayer.requestHash(s);
    const existing = this.row(s.key);
    if (existing) {
      if (existing.request_hash !== requestHash) throw new IdempotencyConflict(s.key);
      if (existing.status === "confirmed" || existing.status === "failed") return existing; // replay
      return this.reconcile(existing); // in flight or interrupted
    }
    const contractId = this.resolver.get(s.contract).contractId;
    this.db
      .prepare(
        `INSERT INTO outbox (idempotency_key, request_hash, method, contract_id, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(s.key, requestHash, s.method, contractId, now(), now());

    // A transaction that fails on the ledger changed nothing but the fee. When it
    // failed without a contract error, the usual cause is a race: another
    // transaction moved the state between simulation and execution (two
    // proposals taking the same id). Simulating again and resending under the
    // same key is then safe, and still sends the effect at most once.
    for (let round = 1; ; round++) {
      await this.buildAndSign(s);
      const row = await this.reconcile(this.row(s.key)!);
      const raced = row.status === "failed" && row.error === LEDGER_FAILURE;
      if (!raced || round >= MAX_REBUILDS) return row;
      this.log("rebuild after ledger failure", { key: s.key, round, hash: row.tx_hash });
      this.update(s.key, { status: "pending", tx_hash: null, envelope: null, error: null });
    }
  }

  private async buildAndSign(s: Submission): Promise<void> {
    try {
      const c = (await this.client(s.contract, s.signer)) as unknown as Record<
        string,
        (args: Record<string, unknown>) => Promise<contract.AssembledTransaction<unknown>>
      >;
      if (typeof c[s.method] !== "function") {
        throw new PermanentError(`Contract ${s.contract} has no method "${s.method}" in its current version.`, "UnknownMethod");
      }
      const tx = await withRetry(() => c[s.method](s.args));
      const sim = tx.simulation;
      if (sim && rpc.Api.isSimulationError(sim)) {
        throw contractError(sim.error) ?? new PermanentError(`Simulation failed: ${sim.error}`, "SimulationFailed");
      }
      await tx.sign();
      const signed = tx.signed!;
      this.update(s.key, { status: "submitted", tx_hash: signed.hash().toString("hex"), envelope: signed.toXDR() });
    } catch (error) {
      this.update(s.key, { status: "failed", error: describe(error) });
      throw error;
    }
  }

  /** Drives a submitted row to a final state. Safe to call any number of times. */
  async reconcile(row: OutboxRow): Promise<OutboxRow> {
    if (row.status === "pending") {
      // Crashed before signing: nothing can have reached the network.
      this.update(row.idempotency_key, { status: "failed", error: "Interrupted before signing; resubmit with a new key." });
      return this.row(row.idempotency_key)!;
    }
    if (row.status !== "submitted" || !row.tx_hash || !row.envelope) return row;

    const known = await withRetry(() => this.server.getTransaction(row.tx_hash!));
    if (known.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
      const tx = TransactionBuilder.fromXDR(row.envelope, this.network.networkPassphrase);
      const sent = await withRetry(
        async () => {
          const r = await this.server.sendTransaction(tx);
          if (r.status === "TRY_AGAIN_LATER") throw new Error("TRY_AGAIN_LATER");
          if (r.status === "ERROR") {
            const detail = r.errorResult?.result().switch().name ?? "unknown";
            throw new PermanentError(`Network refused the transaction: ${detail}`, detail);
          }
          return r; // PENDING or DUPLICATE: both mean the network has it
        },
        { onRetry: (i) => this.log("send retry", { key: row.idempotency_key, ...i, error: describe(i.error) }) },
      ).catch((error) => {
        this.update(row.idempotency_key, { status: "failed", error: describe(error), attempts: row.attempts + 1 });
        throw error;
      });
      this.update(row.idempotency_key, { attempts: row.attempts + 1 });
      this.log("sent", { key: row.idempotency_key, hash: sent.hash, status: sent.status });
    }

    const final = await this.waitFor(row.tx_hash);
    if (final.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      const value = final.returnValue ? toJson(scValToNative(final.returnValue)) : null;
      this.update(row.idempotency_key, { status: "confirmed", result: JSON.stringify(value), error: null });
    } else {
      const text = JSON.stringify(toJson(final), (_k, v) => (typeof v === "object" && v && "toXDR" in v ? v.toXDR("base64") : v));
      const err = contractError(text);
      this.update(row.idempotency_key, { status: "failed", error: err?.message ?? LEDGER_FAILURE });
    }
    return this.row(row.idempotency_key)!;
  }

  private async waitFor(hash: string, timeoutMs = 60_000): Promise<rpc.Api.GetTransactionResponse> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const r = await withRetry(() => this.server.getTransaction(hash));
      if (r.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) return r;
      if (Date.now() > deadline) throw new Error(`timeout waiting for ${hash}`);
      await new Promise((res) => setTimeout(res, 1500));
    }
  }

  /** At boot: finish whatever a previous process left in flight. */
  async recover(): Promise<OutboxRow[]> {
    const rows = this.db.prepare("SELECT * FROM outbox WHERE status IN ('pending', 'submitted')").all() as OutboxRow[];
    const out: OutboxRow[] = [];
    for (const r of rows) {
      this.log("recovering", { key: r.idempotency_key, status: r.status, hash: r.tx_hash });
      out.push(await this.reconcile(r).catch(() => this.row(r.idempotency_key)!));
    }
    return out;
  }
}

const LEDGER_FAILURE = "Transaction failed on the ledger.";
const MAX_REBUILDS = 3;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
