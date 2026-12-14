import type { DatabaseSync } from "node:sqlite";
import { bytes32, toAction } from "./actions.js";
import { canonical, sha256Hex } from "./agents/logbook.js";
import { planYield, type FundState, type Step, type YieldPolicy } from "./agents/yield.js";
import type { ArtifactResolver } from "./artifacts.js";
import type { Relayer } from "./relayer.js";
import { PermanentError } from "./retry.js";
import type { Signer } from "./signer.js";

const TREASURY = "budget_treasury";
const VAULT = "reserve_vault";

type EventRow = { name: string; topics: string; data: string };
type Fund = { project: string; source: string };
type StepResult = { kind: Step["kind"]; amount: string; key?: string; status?: string; txHash?: string | null; error?: string; recommendation?: string };

export type KeeperRun = {
  runKey: string;
  fund: Fund;
  vault: { contractId: string; wasmHash: string | null };
  state: Record<string, string | number>;
  plan: ReturnType<typeof planYield>;
  results: StepResult[];
  logbookHash: string;
  replayed: boolean;
};

/**
 * Runs the yield planner against live contract state, for every fund the
 * indexer has seen. Both contract IDs come from caatinga.artifacts.json on
 * every tick, so a redeploy or an upgrade of either contract is picked up
 * without a restart.
 *
 * Idempotent by construction: each step's key is derived from the state the
 * plan was made from. The same state can only ever produce the same
 * transactions, so a crash, a retry or two keepers running side by side
 * cannot invest twice.
 */
export class YieldKeeper {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly db: DatabaseSync,
    private readonly resolver: ArtifactResolver,
    private readonly relayer: Relayer,
    private readonly agent: () => Signer,
    private readonly policy: YieldPolicy,
    private readonly log: (msg: string, extra?: object) => void = () => {},
  ) {}

  start(intervalMs: number): void {
    const loop = async () => {
      await this.tick().catch((error) => this.log("keeper tick failed, will retry", { error }));
      this.timer = setTimeout(loop, intervalMs);
    };
    this.timer = setTimeout(loop, 2_000);
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  /** Funds (project, source) that received money, from indexed events. */
  funds(): Fund[] {
    const contractId = this.resolver.get(TREASURY).contractId;
    const rows = this.db
      .prepare("SELECT topics, data FROM events WHERE contract_id = ? AND name = 'project_funded'")
      .all(contractId) as EventRow[];
    const seen = new Map<string, Fund>();
    for (const r of rows) {
      const project = String((JSON.parse(r.topics) as unknown[])[0]);
      const source = String((JSON.parse(r.data) as Record<string, string>).source);
      seen.set(`${project}:${source}`, { project, source });
    }
    return [...seen.values()];
  }

  /** Approved budget not yet paid, over the lines this source funds. */
  committed(f: Fund): bigint {
    const contractId = this.resolver.get(TREASURY).contractId;
    const rows = this.db
      .prepare(
        "SELECT name, topics, data FROM events WHERE contract_id = ? AND name IN ('budget_set','expense_recorded','payment_executed') ORDER BY ledger, id",
      )
      .all(contractId) as EventRow[];
    const lines = new Map<string, { budget: bigint; paid: bigint }>();
    for (const r of rows) {
      const d = JSON.parse(r.data) as Record<string, string>;
      if (String((JSON.parse(r.topics) as unknown[])[0]) !== f.project || d.source !== f.source) continue;
      const prev = lines.get(d.line) ?? { budget: 0n, paid: 0n };
      lines.set(
        d.line,
        r.name === "budget_set"
          ? { budget: BigInt(d.budget), paid: prev.paid }
          : { budget: BigInt(d.line_budget), paid: BigInt(d.line_paid) },
      );
    }
    let total = 0n;
    for (const l of lines.values()) if (l.budget > l.paid) total += l.budget - l.paid;
    return total;
  }

  /**
   * Investments this keeper proposed for a fund that people have not yet
   * approved or rejected. While one is open the keeper proposes no other:
   * the state it would plan from is about to change.
   */
  openInvestments(f: Fund): string[] {
    const contractId = this.resolver.get(TREASURY).contractId;
    const decided = new Set(
      (this.db
        .prepare("SELECT topics FROM events WHERE contract_id = ? AND name IN ('proposal_executed','proposal_rejected')")
        .all(contractId) as EventRow[]).map((r) => String((JSON.parse(r.topics) as unknown[])[0])),
    );
    const rows = this.db
      .prepare(
        `SELECT o.result FROM outbox o JOIN keeper_runs k ON o.idempotency_key = k.run_key || ':invest'
          WHERE o.status = 'confirmed' AND o.contract_id = ? AND k.project = ? AND k.source = ?`,
      )
      .all(contractId, f.project, f.source) as { result: string }[];
    return rows.map((r) => String(JSON.parse(r.result))).filter((id) => !decided.has(id));
  }

  async state(f: Fund): Promise<FundState> {
    const signer = this.agent();
    const vault = this.resolver.get(VAULT).contractId;
    const p = bytes32(f.project, "project");
    const s = bytes32(f.source, "source");
    const [liquid, reserve, yieldHeld, cap] = await Promise.all([
      this.relayer.read<bigint>(TREASURY, "funds", { project: p, source: s }, signer),
      this.relayer.read<[bigint, bigint, bigint]>(TREASURY, "reserve", { project: p, source: s, vault }, signer),
      this.relayer.read<bigint>(TREASURY, "yield_of", { project: p, source: s }, signer),
      this.relayer.read<number>(TREASURY, "vault_cap", { vault }, signer),
    ]);
    return {
      liquid: BigInt(liquid),
      committed: this.committed(f),
      principal: BigInt(reserve[0]),
      value: BigInt(reserve[2]),
      yieldHeld: BigInt(yieldHeld),
      capBps: Number(cap),
    };
  }

  async tick(): Promise<object[]> {
    if (this.running) return [];
    this.running = true;
    try {
      const runs: object[] = [];
      for (const f of this.funds()) runs.push(await this.runFund(f));
      return runs;
    } finally {
      this.running = false;
    }
  }

  async runFund(f: Fund): Promise<KeeperRun | ReturnType<YieldKeeper["view"]>> {
    const vaultRef = this.resolver.get(VAULT);
    const state = await this.state(f);
    const open = this.openInvestments(f);
    const planned = planYield(state, this.policy);
    const plan = open.length
      ? { ...planned, steps: planned.steps.filter((x) => x.kind !== "invest"), waitingOn: open }
      : planned;
    const stateJson = Object.fromEntries(Object.entries(state).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v]));
    // The same state can come back later (invest, earn, harvest, invest again):
    // the latest event on the treasury and the vault tells those runs apart,
    // while a retry of an unfinished run still maps to the same key.
    const ids = [this.resolver.get(TREASURY).contractId, vaultRef.contractId];
    const seen = this.db
      .prepare("SELECT COUNT(*) AS n, MAX(ledger) AS ledger FROM events WHERE contract_id IN (?, ?)")
      .get(...ids) as { n: number; ledger: number | null };
    const runKey = `yield:${sha256Hex(canonical({ f, vault: vaultRef.contractId, state: stateJson, seen: `${seen.n}:${seen.ledger ?? 0}` })).slice(0, 24)}`;

    const stored = this.db.prepare("SELECT * FROM keeper_runs WHERE run_key = ?").get(runKey) as Record<string, string> | undefined;
    if (stored) return this.view(stored, true);

    const signer = this.agent();
    const results: StepResult[] = [];
    for (const step of plan.steps) {
      const key = `${runKey}:${step.kind}`;
      const base = { kind: step.kind, amount: step.amount.toString() };
      try {
        if (step.kind === "refund") {
          results.push({ ...base, recommendation: `An admin should propose RefundYield of ${step.amount} to ${step.to}` });
          continue;
        }
        const row =
          step.kind === "invest"
            ? await this.relayer.submit({
                key,
                contract: TREASURY,
                method: "propose",
                args: {
                  proposer: signer.publicKey,
                  action: toAction({ type: "Invest", project: f.project, source: f.source, vault: vaultRef.contractId, amount: step.amount.toString() }),
                },
                signer,
              })
            : await this.relayer.submit({
                key,
                contract: TREASURY,
                method: "divest",
                args: {
                  caller: signer.publicKey,
                  project: bytes32(f.project, "project"),
                  source: bytes32(f.source, "source"),
                  vault: vaultRef.contractId,
                  amount: step.amount,
                },
                signer,
              });
        results.push({ ...base, key, status: row.status, txHash: row.tx_hash });
      } catch (error) {
        results.push({ ...base, key, error: error instanceof Error ? error.message : String(error) });
        // A permanent rejection (cap, policy) is final for this state; anything else is retried next tick.
        if (!(error instanceof PermanentError)) break;
      }
    }

    const entry = {
      v: 1,
      agent: "yield-keeper",
      agentKey: signer.publicKey,
      fund: f,
      vault: { contractId: vaultRef.contractId, wasmHash: vaultRef.wasmHash ?? null },
      policy: { ...this.policy, minMove: this.policy.minMove.toString(), harvestMin: this.policy.harvestMin.toString() },
      state: stateJson,
      plan: { steps: plan.steps.map((s) => ({ ...s, amount: s.amount.toString() })), basis: plan.basis, waitingOn: open },
      results,
      at: new Date().toISOString(),
    };
    const logbookHash = sha256Hex(canonical(entry));
    const transient = results.some((r) => r.error && !r.status);
    if (plan.steps.length > 0 && !transient) {
      this.db
        .prepare(
          "INSERT OR IGNORE INTO keeper_runs (run_key, project, source, vault, vault_wasm, state, plan, results, logbook_hash, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
        )
        .run(runKey, f.project, f.source, vaultRef.contractId, vaultRef.wasmHash ?? null, JSON.stringify(stateJson), JSON.stringify(entry.plan), JSON.stringify(results), logbookHash, entry.at);
      this.log("keeper run", { runKey, steps: plan.steps.map((s) => s.kind), logbookHash });
    }
    return { runKey, fund: f, vault: entry.vault, state: stateJson, plan, results, logbookHash, replayed: false };
  }

  view(r: Record<string, string>, replayed = false) {
    return {
      runKey: r.run_key,
      fund: { project: r.project, source: r.source },
      vault: { contractId: r.vault, wasmHash: r.vault_wasm },
      state: JSON.parse(r.state),
      plan: JSON.parse(r.plan),
      results: JSON.parse(r.results),
      logbookHash: r.logbook_hash,
      createdAt: r.created_at,
      replayed,
    };
  }

  /** Runs against the live reserve; older deployments keep their logbook but drop out of view. */
  runs(limit = 50) {
    const vault = this.resolver.get(VAULT).contractId;
    const treasury = this.resolver.get(TREASURY).contractId;
    // An investment is only a proposal: say whether people approved or rejected it.
    const outcome = new Map<string, "approved" | "rejected">();
    for (const e of this.db
      .prepare("SELECT name, topics FROM events WHERE contract_id = ? AND name IN ('proposal_executed','proposal_rejected')")
      .all(treasury) as EventRow[]) {
      outcome.set(String((JSON.parse(e.topics) as unknown[])[0]), e.name === "proposal_executed" ? "approved" : "rejected");
    }
    const proposalOf = this.db.prepare("SELECT result FROM outbox WHERE idempotency_key = ? AND status = 'confirmed'");
    return (this.db
      .prepare("SELECT * FROM keeper_runs WHERE vault = ? ORDER BY created_at DESC LIMIT ?")
      .all(vault, limit) as Record<string, string>[]).map((r) => {
      const v = this.view(r);
      v.results = (v.results as { kind: string; key?: string }[]).map((x) => {
        if (x.kind !== "invest" || !x.key) return x;
        const row = proposalOf.get(x.key) as { result: string } | undefined;
        const id = row ? String(JSON.parse(row.result)) : null;
        return { ...x, proposal: id, decision: id ? (outcome.get(id) ?? "open") : null };
      });
      return v;
    });
  }
}
