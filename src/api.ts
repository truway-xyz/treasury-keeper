import Fastify, { type FastifyReply } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { toAction } from "./actions.js";
import type { ArtifactResolver } from "./artifacts.js";
import type { Indexer } from "./indexer.js";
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
  signers: { proposer: () => Signer; approver: () => Signer };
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

export function buildApi({ db, resolver, indexer, relayer, signers }: Deps) {
  const app = Fastify({ logger: false });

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
