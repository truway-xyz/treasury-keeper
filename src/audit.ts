import type { DatabaseSync } from "node:sqlite";
import { canonical, sha256Hex } from "./agents/logbook.js";
import type { ArtifactResolver } from "./artifacts.js";

const TREASURY = "budget_treasury";

type Ev = { name: string; ledger: number; tx_hash: string; topics: string; data: string };
export type Finding = { severity: "high" | "medium" | "info"; code: string; detail: string };

/**
 * Audit report of one project in a treasury, built only from what the
 * indexer read from the ledger plus the agents' own logbooks, and sealed
 * with the SHA-256 of its canonical JSON so whoever buys it can check it
 * was not edited afterwards.
 *
 * What it checks:
 *  - every expense on the ledger has a receipt hash;
 *  - every agent decision in the logbook still hashes to what was recorded,
 *    and the ones that proposed carry that hash on the ledger;
 *  - each budget line stays within its budget;
 *  - the contract code on the ledger matches the Caatinga artifact;
 *  - returns earned by idle funds went back to the funder.
 */
export function buildAudit(db: DatabaseSync, resolver: ArtifactResolver, project: string, now = new Date()) {
  const ref = resolver.get(TREASURY);
  const events = (names: string[]) =>
    (db
      .prepare(`SELECT name, ledger, tx_hash, topics, data FROM events WHERE contract_id = ? AND name IN (${names.map(() => "?").join(",")}) ORDER BY ledger, id`)
      .all(ref.contractId, ...names) as Ev[]).map((e) => ({
      name: e.name,
      ledger: e.ledger,
      tx: e.tx_hash,
      topics: JSON.parse(e.topics) as unknown[],
      data: JSON.parse(e.data) as Record<string, string>,
    }));
  const mine = <T extends { topics: unknown[] }>(xs: T[]) => xs.filter((e) => String(e.topics[0]) === project);
  const findings: Finding[] = [];

  // Budget lines and spending.
  const lines = new Map<string, { line: string; source: string; chart: string; account: string; currency: string; budget: string; paid: string }>();
  const spend = mine(events(["budget_set", "expense_recorded", "payment_executed"]));
  for (const e of spend) {
    const prev = lines.get(e.data.line);
    if (e.name === "budget_set") {
      lines.set(e.data.line, { line: e.data.line, source: e.data.source, chart: e.data.chart, account: e.data.account, currency: e.data.currency, budget: e.data.budget, paid: prev?.paid ?? "0" });
    } else if (prev) {
      lines.set(e.data.line, { ...prev, budget: e.data.line_budget, paid: e.data.line_paid });
    }
  }
  for (const l of lines.values()) {
    if (BigInt(l.paid) > BigInt(l.budget)) findings.push({ severity: "high", code: "line_over_budget", detail: `Line ${l.line.slice(0, 12)} paid ${l.paid} over budget ${l.budget}` });
  }
  const expenses = spend
    .filter((e) => e.name !== "budget_set")
    .map((e) => ({ kind: e.name, ledger: e.ledger, tx: e.tx, line: e.data.line, amount: e.data.amount, receipt: e.data.receipt_hash, paymentRef: e.data.payment_ref ?? e.data.reference ?? null }));
  for (const x of expenses) {
    if (!x.receipt || /^0+$/.test(x.receipt)) findings.push({ severity: "high", code: "missing_receipt", detail: `Expense at ledger ${x.ledger} has no receipt hash` });
  }

  // Agent logbook: recompute every hash, and match proposals to the ledger.
  const refs = new Set(expenses.map((x) => x.paymentRef).filter(Boolean));
  const runs = db
    .prepare("SELECT agent, subject, decision, entry, logbook_hash, proposal_key, created_at FROM agent_runs WHERE project = ? ORDER BY created_at")
    .all(project) as Record<string, string>[];
  const agentRuns = runs.map((r) => {
    const verified = sha256Hex(r.entry) === r.logbook_hash;
    const onLedger = refs.has(r.logbook_hash);
    if (!verified) findings.push({ severity: "high", code: "logbook_tampered", detail: `Agent run on ${r.subject} no longer matches its hash` });
    return { agent: r.agent, subject: r.subject, decision: r.decision, logbookHash: r.logbook_hash, verified, proposed: !!r.proposal_key, onLedger, at: r.created_at };
  });
  const flagged = agentRuns.filter((r) => r.decision === "flag").length;
  if (flagged) findings.push({ severity: "info", code: "agent_flags", detail: `${flagged} expense(s) flagged by the receipts agent for a person to review` });

  // Reserve: investments, harvests, refunds.
  const reserve = mine(events(["reserve_moved", "yield_accrued", "yield_refunded"])).map((e) => ({ kind: e.name, ledger: e.ledger, tx: e.tx, amount: e.data.amount, data: e.data }));
  const earned = reserve.filter((r) => r.kind === "yield_accrued").reduce((a, r) => a + BigInt(r.amount), 0n);
  const refunded = reserve.filter((r) => r.kind === "yield_refunded").reduce((a, r) => a + BigInt(r.amount), 0n);
  if (earned > refunded) findings.push({ severity: "medium", code: "returns_not_refunded", detail: `${earned - refunded} of ${earned} earned in returns still held by the treasury` });

  // Yield keeper decisions for this project, with their logbook hashes.
  const keeperRuns = (db
    .prepare("SELECT run_key, plan, results, logbook_hash, vault, vault_wasm, created_at FROM keeper_runs WHERE project = ? ORDER BY created_at")
    .all(project) as Record<string, string>[]).map((r) => ({
    runKey: r.run_key,
    steps: (JSON.parse(r.plan) as { steps: { kind: string; amount: string }[] }).steps.map((x) => `${x.kind} ${x.amount}`),
    results: (JSON.parse(r.results) as { kind: string; status?: string; recommendation?: string; error?: string }[]).map((x) => x.status ?? x.recommendation ?? x.error),
    vault: r.vault,
    vaultWasm: r.vault_wasm,
    logbookHash: r.logbook_hash,
    at: r.created_at,
  }));

  // Code on the ledger vs. the Caatinga artifact.
  const upgrades = events(["contract_upgraded"]);
  const lastUpgrade = upgrades.at(-1);
  const ledgerWasm = lastUpgrade?.data.wasm_hash ?? null;
  const inSync = ledgerWasm === null || ledgerWasm === ref.wasmHash;
  if (!inSync) findings.push({ severity: "high", code: "artifact_drift", detail: `Ledger runs ${ledgerWasm}, artifact says ${ref.wasmHash}` });

  const report = {
    v: 1,
    kind: "treasury-audit",
    project,
    treasury: { contractId: ref.contractId, artifactWasmHash: ref.wasmHash ?? null, ledgerWasmHash: ledgerWasm, inSync, upgrades: upgrades.length },
    lines: [...lines.values()],
    expenses,
    agentRuns,
    keeperRuns,
    reserve: { moves: reserve, earned: earned.toString(), refunded: refunded.toString() },
    findings,
    generatedAt: now.toISOString(),
  };
  return { report, reportHash: sha256Hex(canonical(report)) };
}

/** Projects the indexer has seen budgets for (free listing). */
export function auditableProjects(db: DatabaseSync, resolver: ArtifactResolver): string[] {
  const rows = db
    .prepare("SELECT DISTINCT topics FROM events WHERE contract_id = ? AND name = 'budget_set'")
    .all(resolver.get(TREASURY).contractId) as { topics: string }[];
  return [...new Set(rows.map((r) => String((JSON.parse(r.topics) as unknown[])[0])))];
}
