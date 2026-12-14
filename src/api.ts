import Fastify, { type FastifyReply } from "fastify";
import { paymentMiddleware, x402ResourceServer } from "@x402/fastify";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import { auditableProjects, buildAudit } from "./audit.js";
import type { DatabaseSync } from "node:sqlite";
import { bytes32, toAction } from "./actions.js";
import { canonical, sha256Hex } from "./agents/logbook.js";
import { reviewReceipt, type Invoice, type Judge } from "./agents/receipts.js";
import type { ArtifactResolver } from "./artifacts.js";
import type { Indexer } from "./indexer.js";
import type { YieldKeeper } from "./keeper.js";
import { IdempotencyConflict, type OutboxRow, type Relayer } from "./relayer.js";

/** The signed envelope stays internal: clients get the hash, not the XDR. */
const publicRow = ({ envelope: _e, ...row }: OutboxRow) => row;
import { PermanentError } from "./retry.js";
import type { Signer } from "./signer.js";

const CONTRACT = "budget_treasury";

type Deps = {
  db: DatabaseSync;
  resolver: ArtifactResolver;
  indexer: Indexer;
  relayer: Relayer;
  signers: { proposer: () => Signer; approver: () => Signer; agent?: () => Signer };
  judge?: Judge & { model?: string };
  keeper?: YieldKeeper;
  /** x402: who gets paid for audit reports. Unset: the paid route fails closed (503). */
  audit?: { payTo: string; price: string; network: string; facilitatorUrl: string };
};

type Row = { name: string; ledger: number; closed_at: string; tx_hash: string; topics: string; data: string };
const parse = (r: Row) => ({
  name: r.name,
  ledger: r.ledger,
  closedAt: r.closed_at,
  txHash: r.tx_hash,
  topics: JSON.parse(r.topics) as unknown[],
  data: JSON.parse(r.data) as Record<string, string>,
});

export function buildApi({ db, resolver, indexer, relayer, signers, judge, keeper, audit }: Deps) {
  const app = Fastify({ logger: false });

  // Auditor agent: the report is sold per request over x402. The facilitator
  // verifies and settles the USDC payment (and sponsors the fee); the report
  // is only sent once settlement succeeds.
  if (audit) {
    const facilitator = new HTTPFacilitatorClient({ url: audit.facilitatorUrl });
    const server = new x402ResourceServer(facilitator).register(audit.network as `${string}:${string}`, new ExactStellarScheme());
    paymentMiddleware(
      app,
      {
        "GET /audit/report": {
          accepts: [{ scheme: "exact", price: audit.price, network: audit.network as `${string}:${string}`, payTo: audit.payTo }],
          description: "Sealed audit report of one project in a public treasury (budget lines, receipts, agent logbook, reserve, code vs. Caatinga artifact)",
          mimeType: "application/json",
        },
      },
      server,
    );
  }

  const fail = (reply: FastifyReply, error: unknown) => {
    if (error instanceof IdempotencyConflict) return reply.code(422).send({ error: error.message });
    if (error instanceof PermanentError) return reply.code(409).send({ error: error.message, code: error.code });
    if (error instanceof TypeError) return reply.code(400).send({ error: error.message });
    return reply.code(503).send({ error: error instanceof Error ? error.message : String(error), retryable: true });
  };

  const idemKey = (headers: Record<string, unknown>) => {
    const key = headers["idempotency-key"];
    if (typeof key !== "string" || key.length < 8) throw new TypeError("Idempotency-Key header (8+ chars) is required");
    return key;
  };

  const eventsOf = (names: string[]) => {
    const contractId = resolver.get(CONTRACT).contractId;
    return (db
      .prepare(`SELECT * FROM events WHERE contract_id = ? AND name IN (${names.map(() => "?").join(",")}) ORDER BY ledger, id`)
      .all(contractId, ...names) as Row[]).map(parse);
  };

  /** Yield keeper: what it decided, from which state, and the logbook hash of each run. */
  app.get("/keeper/runs", async (_req, reply) => {
    if (!keeper) return reply.code(404).send({ error: "Keeper off: set AGENT_IDENTITY and deploy reserve_vault with ctg" });
    return keeper.runs();
  });
  // Fund state takes four contract reads (about 2 s on testnet RPC). It only
  // changes when a transaction lands, so it is served from memory until the
  // indexer sees a new event, a simulated yield is credited, or 20 s pass.
  let fundsCache: { stamp: string; at: number; body: object[] } | null = null;
  const eventStamp = () => {
    const r = db.prepare("SELECT COUNT(*) AS n, MAX(id) AS last FROM events").get() as { n: number; last: string | null };
    return `${r.n}:${r.last ?? ""}:${resolver.get(CONTRACT).contractId}`;
  };
  app.get("/keeper/funds", async (_req, reply) => {
    if (!keeper) return reply.code(404).send({ error: "Keeper off" });
    const stamp = eventStamp();
    if (fundsCache && fundsCache.stamp === stamp && Date.now() - fundsCache.at < 20_000) return fundsCache.body;
    const out = [];
    for (const f of keeper.funds()) {
      const s = await keeper.state(f);
      out.push({ ...f, ...Object.fromEntries(Object.entries(s).map(([k, v]) => [k, String(v)])) });
    }
    fundsCache = { stamp, at: Date.now(), body: out };
    return out;
  });
  /** Runs one keeper pass now (same idempotency as the timer). */
  app.post("/keeper/tick", async (_req, reply) => {
    if (!keeper) return reply.code(404).send({ error: "Keeper off" });
    try {
      return await keeper.tick();
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** Proposals nobody has approved or rejected yet; the keeper's carry the amount it planned. */
  app.get("/proposals/open", async () => {
    const decided = new Set(eventsOf(["proposal_executed", "proposal_rejected"]).map((e) => String(e.topics[0])));
    const byKeeper = new Map<string, { amount: string; project: string; source: string; runKey: string }>();
    const rows = db
      .prepare(
        `SELECT o.result, k.project, k.source, k.run_key, k.plan FROM outbox o
           JOIN keeper_runs k ON o.idempotency_key = k.run_key || ':invest'
          WHERE o.status = 'confirmed' AND o.contract_id = ?`,
      )
      // Proposal ids restart at 1 on every deployment: match on the live contract only.
      .all(resolver.get(CONTRACT).contractId) as { result: string; project: string; source: string; run_key: string; plan: string }[];
    for (const r of rows) {
      const step = (JSON.parse(r.plan) as { steps: { kind: string; amount: string }[] }).steps.find((x) => x.kind === "invest");
      byKeeper.set(String(JSON.parse(r.result)), { amount: step?.amount ?? "0", project: r.project, source: r.source, runKey: r.run_key });
    }
    return eventsOf(["proposal_created"])
      .filter((e) => !decided.has(String(e.topics[0])))
      .map((e) => {
        const id = String(e.topics[0]);
        return { id, kind: e.data.kind, proposer: e.data.proposer, ledger: e.ledger, txHash: e.txHash, keeper: byKeeper.get(id) ?? null };
      });
  });

  /** Testnet only: adds returns to the vault, as a real yield source would. */
  app.post<{ Body: { amount?: string } }>("/keeper/simulate-yield", async (req, reply) => {
    try {
      if (resolver.get(CONTRACT).network !== "testnet") return reply.code(403).send({ error: "Only on testnet" });
      const signer = signers.proposer();
      const assets = BigInt(req.body?.amount ?? "3000000");
      // Up to 100,000 units of the token per call: enough for a year on a large program.
      if (assets <= 0n || assets > 1_000_000_000_000n) throw new TypeError("amount must be between 1 and 1000000000000 base units");
      const row = await relayer.submit({
        key: idemKey(req.headers),
        contract: "reserve_vault",
        method: "accrue",
        args: { from: signer.publicKey, assets },
        signer,
      });
      fundsCache = null;
      return reply.code(row.status === "failed" ? 409 : 200).send(publicRow(row));
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.get("/audit/projects", async () => ({
    projects: auditableProjects(db, resolver),
    report: audit ? { path: "/audit/report?project=<hex>", price: audit.price, network: audit.network, payTo: audit.payTo } : null,
  }));
  app.get<{ Querystring: { project?: string } }>("/audit/report", async (req, reply) => {
    if (!audit) return reply.code(503).send({ error: "Audit reports are off: set AUDIT_PAY_TO" });
    const project = req.query.project ?? "";
    if (!/^[0-9a-f]{64}$/.test(project)) return reply.code(400).send({ error: "project must be 64 hex characters (see /audit/projects)" });
    return buildAudit(db, resolver, project);
  });

  app.get("/health", async (_req, reply) => {
    const gaps = db.prepare("SELECT * FROM gaps ORDER BY detected_at DESC LIMIT 5").all();
    const outbox = db.prepare("SELECT status, COUNT(*) AS n FROM outbox GROUP BY status").all();
    const body = { indexer: indexer.status, contracts: resolver.all(), gaps, outbox };
    return reply.code(indexer.status.state === "degraded" ? 503 : 200).send(body);
  });

  app.get("/contracts", async () => resolver.all());

  app.get<{ Querystring: { name?: string; limit?: string } }>("/events", async (req) => {
    const limit = Math.min(Number(req.query.limit ?? 50), 500);
    const contractId = resolver.get(CONTRACT).contractId;
    const rows = req.query.name
      ? db.prepare("SELECT * FROM events WHERE contract_id = ? AND name = ? ORDER BY ledger DESC, id DESC LIMIT ?").all(contractId, req.query.name, limit)
      : db.prepare("SELECT * FROM events WHERE contract_id = ? ORDER BY ledger DESC, id DESC LIMIT ?").all(contractId, limit);
    return (rows as Row[]).map(parse);
  });

  /** Budget execution per line: budget, paid, remaining. Built only from events. */
  /**
   * Receipts agent. Reviews an expense against its budget line as the ledger
   * shows it, asks the model whether the purchase fits the line, and, only if
   * everything passes and `propose` is true, proposes the expense on chain
   * signed by the agent identity, with the logbook hash as payment reference.
   * Idempotent per Idempotency-Key: a replay returns the stored review.
   */
  app.post<{
    Body: {
      expense: { id: string; reference?: string; amount: number; currency: string; concept?: string; category?: string; beneficiary?: string; taxId?: string; invoiceDate?: string; receipt: string };
      project: string;
      line: string;
      source: string;
      invoice?: Invoice;
      propose?: boolean;
    };
  }>("/agents/receipts/review", async (req, reply) => {
    try {
      const key = idemKey(req.headers);
      const stored = db.prepare("SELECT * FROM agent_runs WHERE idempotency_key = ?").get(key) as Record<string, string> | undefined;
      if (stored) return { ...runView(stored), replayed: true };
      const b = req.body ?? ({} as never);
      if (!b.expense || typeof b.expense.amount !== "number") throw new TypeError("expense.amount (number, in currency units) is required");
      const hex = (v: string, f: string) => bytes32(v, f).toString("hex");
      const project = hex(b.project, "project");
      const lineId = hex(b.line, "line");
      const receipt = hex(b.expense.receipt, "expense.receipt");

      type LineState = { name: string; chart: string; account: string; currency: string; budget: bigint; paid: bigint };
      let line = null as LineState | null;
      for (const e of eventsOf(["budget_set", "expense_recorded", "payment_executed"])) {
        if (String(e.topics[0]) !== project || e.data.line !== lineId) continue;
        const prev: LineState | null = line;
        if (e.name === "budget_set") line = { name: b.line, chart: e.data.chart, account: e.data.account, currency: e.data.currency, budget: BigInt(e.data.budget), paid: prev?.paid ?? 0n };
        else if (prev) line = { ...prev, paid: BigInt(e.data.line_paid), budget: BigInt(e.data.line_budget) };
      }
      const dup = eventsOf(["expense_recorded"]).find((e) => e.data.receipt_hash === receipt);
      const review = await reviewReceipt(
        {
          expense: { ...b.expense, receiptHash: receipt },
          line: line && { name: line.name, chart: line.chart, account: line.account, currency: line.currency },
          remaining: line ? Number(line.budget - line.paid) / 1e7 : null,
          duplicateOf: dup ? `ledger ${dup.ledger}` : null,
          invoice: b.invoice ?? null,
        },
        { judge, model: judge?.model ?? null, agentKey: signers.agent ? signers.agent().publicKey : null },
      );

      let proposal: OutboxRow | null = null;
      if (review.decision === "propose" && b.propose) {
        if (!signers.agent) throw new PermanentError("No AGENT_IDENTITY configured: the agent can review but not propose");
        const signer = signers.agent();
        proposal = await relayer.submit({
          key: `${key}:propose`,
          contract: CONTRACT,
          method: "propose",
          args: {
            proposer: signer.publicKey,
            action: toAction({
              type: "RecordExpense",
              project: b.project,
              line: b.line,
              source: b.source,
              amount: String(Math.round(b.expense.amount * 1e7)),
              chart: line!.chart,
              account: line!.account,
              receipt,
              paymentRef: review.logbookHash,
              payeeRef: b.expense.taxId ?? b.expense.beneficiary ?? "unknown",
            }),
          },
          signer,
        });
      }
      db.prepare(
        "INSERT INTO agent_runs (idempotency_key, agent, subject, decision, summary, entry, logbook_hash, proposal_key, created_at, project) VALUES (?, 'receipts', ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(key, b.expense.id, review.decision, review.summary, canonical(review.entry), review.logbookHash, proposal ? `${key}:propose` : null, new Date().toISOString(), project);
      return { ...review, proposal: proposal && publicRow(proposal) };
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** The agent's logbook. Anyone can recompute sha256(entry) and compare it with logbookHash. */
  app.get("/agents/runs", async () =>
    (db.prepare("SELECT * FROM agent_runs ORDER BY created_at DESC LIMIT 100").all() as Record<string, string>[]).map(runView),
  );

  const runView = (r: Record<string, string>) => {
    const entry = JSON.parse(r.entry);
    const proposal = r.proposal_key ? (db.prepare("SELECT * FROM outbox WHERE idempotency_key = ?").get(r.proposal_key) as OutboxRow | undefined) : undefined;
    return {
    key: r.idempotency_key,
    agent: r.agent,
    subject: r.subject,
    decision: r.decision,
    summary: r.summary,
    checks: entry.checks,
    judgement: entry.judgement,
    entry,
    logbookHash: r.logbook_hash,
    verified: sha256Hex(r.entry) === r.logbook_hash,
    proposal: proposal ? publicRow(proposal) : null,
    createdAt: r.created_at,
    };
  };

  app.get("/treasury/lines", async () => {
    const lines = new Map<string, Record<string, string>>();
    for (const e of eventsOf(["budget_set", "expense_recorded", "payment_executed"])) {
      const key = `${e.topics[0]}:${e.data.line}`;
      const cur = lines.get(key) ?? { project: String(e.topics[0]), line: e.data.line, paid: "0" };
      if (e.name === "budget_set") Object.assign(cur, { budget: e.data.budget, chart: e.data.chart, account: e.data.account, currency: e.data.currency, source: e.data.source });
      else Object.assign(cur, { paid: e.data.line_paid, budget: e.data.line_budget });
      lines.set(key, cur);
    }
    return [...lines.values()].map((l) => ({ ...l, remaining: (BigInt(l.budget ?? "0") - BigInt(l.paid ?? "0")).toString() }));
  });

  /** Journal (libro diario): one entry per expense or payment, with its account and support. */
  app.get("/treasury/journal", async () =>
    eventsOf(["expense_recorded", "payment_executed"]).map((e) => ({
      date: e.closedAt,
      kind: e.name === "payment_executed" ? "payment" : "expense",
      project: e.topics[0],
      line: e.data.line,
      chart: e.data.chart,
      account: e.data.account,
      amount: e.data.amount,
      currency: e.data.currency,
      receipt: e.data.receipt_hash,
      proposalId: e.data.proposal_id,
      proposer: e.data.proposer,
      approver: e.data.approver,
      txHash: e.txHash,
    })),
  );

  app.post<{ Body: { action: Record<string, unknown> } }>("/proposals", async (req, reply) => {
    try {
      const signer = signers.proposer();
      const row = await relayer.submit({
        key: idemKey(req.headers),
        contract: CONTRACT,
        method: "propose",
        args: { proposer: signer.publicKey, action: toAction(req.body?.action ?? {}) },
        signer,
      });
      return reply.code(row.status === "failed" ? 409 : 200).send(publicRow(row));
    } catch (error) {
      return fail(reply, error);
    }
  });

  for (const verb of ["approve", "reject"] as const) {
    app.post<{ Params: { id: string } }>(`/proposals/:id/${verb}`, async (req, reply) => {
      try {
        const signer = signers.approver();
        const who = verb === "approve" ? "approver" : "member";
        const row = await relayer.submit({
          key: idemKey(req.headers),
          contract: CONTRACT,
          method: verb,
          args: { [who]: signer.publicKey, id: BigInt(req.params.id) },
          signer,
        });
        return reply.code(row.status === "failed" ? 409 : 200).send(publicRow(row));
      } catch (error) {
        return fail(reply, error);
      }
    });
  }

  app.get<{ Params: { key: string } }>("/outbox/:key", async (req, reply) => {
    const row = db.prepare("SELECT * FROM outbox WHERE idempotency_key = ?").get(req.params.key);
    return row ? publicRow(row as OutboxRow) : reply.code(404).send({ error: "unknown key" });
  });

  return app;
}
