import { EventEmitter } from "node:events";
import type { DatabaseSync } from "node:sqlite";
import { rpc } from "@stellar/stellar-sdk";
import type { ArtifactResolver, ContractRef } from "./artifacts.js";
import { now } from "./db.js";
import { decodeScVal } from "./decode.js";
import { withRetry } from "./retry.js";

export type IndexedEvent = {
  id: string;
  contractId: string;
  name: string;
  ledger: number;
  closedAt: string;
  txHash: string;
  topics: unknown[];
  data: unknown;
};

export type IndexerStatus = {
  state: "starting" | "ok" | "degraded";
  latestLedger?: number;
  oldestLedger?: number;
  retentionWindowLedgers?: number;
  contracts: Record<string, { contractId: string; lastLedger: number; lagLedgers?: number }>;
  lastError?: string;
  lastErrorAt?: string;
  consecutiveFailures: number;
};

const PAGE = 200;

/**
 * Follows the events of every contract the resolver knows.
 *
 * Reliability rules (learned on StellarScan, docs/STELLAR.md there):
 *  - RPC keeps a bounded window of events. Read it from getHealth on every
 *    tick instead of assuming it; on 2026-08-05 mainnet kept 7 days, not 24 h.
 *  - If the stored position fell out of that window (the service was down too
 *    long), do not fail and do not pretend: record the gap and resume at the
 *    oldest ledger the RPC still has.
 *  - Store a page of events and the cursor in one transaction. Inserts are
 *    keyed by the RPC event id, so replaying a page never duplicates a row.
 */
export class Indexer extends EventEmitter {
  private timer?: NodeJS.Timeout;
  private stopped = false;
  readonly status: IndexerStatus = { state: "starting", contracts: {}, consecutiveFailures: 0 };

  constructor(
    private readonly db: DatabaseSync,
    private readonly server: rpc.Server,
    private readonly resolver: ArtifactResolver,
    private readonly opts: { intervalMs: number; contracts: string[]; startLedger?: number },
  ) {
    super();
  }

  start(): void {
    this.stopped = false;
    const loop = async () => {
      await this.tick();
      if (!this.stopped) this.timer = setTimeout(loop, this.opts.intervalMs);
    };
    void loop();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  async tick(): Promise<void> {
    try {
      const health = await withRetry(() => this.server.getHealth(), {
        attempts: 3,
        onRetry: ({ attempt, delayMs, error }) => this.emit("retry", { op: "getHealth", attempt, delayMs, error }),
      });
      Object.assign(this.status, {
        latestLedger: health.latestLedger,
        oldestLedger: health.oldestLedger,
        retentionWindowLedgers: health.ledgerRetentionWindow,
      });
      for (const name of this.opts.contracts) {
        await this.follow(this.resolver.get(name), health);
      }
      this.status.state = "ok";
      this.status.consecutiveFailures = 0;
    } catch (error) {
      // Keep the process alive: the next tick resumes from the stored cursor.
      this.status.state = "degraded";
      this.status.consecutiveFailures += 1;
      this.status.lastError = error instanceof Error ? error.message : String(error);
      this.status.lastErrorAt = now();
      this.emit("failure", error);
    }
  }

  private cursorOf(contractId: string) {
    return this.db
      .prepare("SELECT rpc_cursor, last_ledger FROM cursors WHERE contract_id = ?")
      .get(contractId) as { rpc_cursor: string | null; last_ledger: number } | undefined;
  }

  private async follow(ref: ContractRef, health: rpc.Api.GetHealthResponse): Promise<void> {
    const filters = [{ type: "contract" as const, contractIds: [ref.contractId] }];
    let row = this.cursorOf(ref.contractId);

    if (row && row.last_ledger < health.oldestLedger - 1) {
      // Out of the retention window: record exactly what was lost.
      this.db
        .prepare("INSERT INTO gaps (contract_id, from_ledger, to_ledger, detected_at) VALUES (?, ?, ?, ?)")
        .run(ref.contractId, row.last_ledger + 1, health.oldestLedger - 1, now());
      this.emit("gap", { contractId: ref.contractId, from: row.last_ledger + 1, to: health.oldestLedger - 1 });
      this.saveCursor(ref.contractId, null, health.oldestLedger - 1);
      row = this.cursorOf(ref.contractId);
    }

    for (;;) {
      const request: rpc.Api.GetEventsRequest = row?.rpc_cursor
        ? { filters, cursor: row.rpc_cursor, limit: PAGE }
        : {
            filters,
            startLedger: Math.max(health.oldestLedger, row ? row.last_ledger + 1 : this.opts.startLedger ?? health.oldestLedger),
            limit: PAGE,
          };
      const page = await withRetry(() => this.server.getEvents(request), {
        onRetry: ({ attempt, delayMs, error }) => this.emit("retry", { op: "getEvents", attempt, delayMs, error }),
      });

      // RPC scans a bounded ledger range per request and returns a cursor at
      // the end of what it scanned, even with no events: keep paging until
      // the cursor reaches the tip. The cursor encodes its ledger (TOID >> 32).
      const scannedTo = Math.min(cursorLedger(page.cursor) ?? page.latestLedger, page.latestLedger);
      const fresh = this.store(ref.contractId, page.events, page.cursor, scannedTo);
      for (const e of fresh) this.emit("event", e);
      this.status.contracts[ref.name] = {
        contractId: ref.contractId,
        lastLedger: scannedTo,
        lagLedgers: page.latestLedger - scannedTo,
      };
      if (page.events.length < PAGE && scannedTo >= page.latestLedger - 1) return;
      row = this.cursorOf(ref.contractId);
    }
  }

  /** Stores a page and advances the cursor atomically. Returns only the events not seen before. */
  store(contractId: string, events: rpc.Api.EventResponse[], cursor: string, lastLedger: number): IndexedEvent[] {
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO events (id, contract_id, name, ledger, closed_at, tx_hash, topics, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const fresh: IndexedEvent[] = [];
    this.db.exec("BEGIN");
    try {
      for (const e of events) {
        // Since protocol 23 RPC returns only events of successful calls and
        // omits this field; an explicit false is still honoured.
        if (e.inSuccessfulContractCall === false) continue;
        const topics = e.topic.map(decodeScVal);
        const ev: IndexedEvent = {
          id: e.id,
          contractId,
          name: String(topics[0]),
          ledger: e.ledger,
          closedAt: e.ledgerClosedAt,
          txHash: e.txHash,
          topics: topics.slice(1),
          data: decodeScVal(e.value),
        };
        const res = insert.run(ev.id, contractId, ev.name, ev.ledger, ev.closedAt, ev.txHash, JSON.stringify(ev.topics), JSON.stringify(ev.data));
        if (res.changes > 0) fresh.push(ev);
      }
      this.saveCursor(contractId, cursor, lastLedger);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return fresh;
  }

  private saveCursor(contractId: string, cursor: string | null, lastLedger: number): void {
    this.db
      .prepare(
        `INSERT INTO cursors (contract_id, rpc_cursor, last_ledger, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (contract_id) DO UPDATE SET rpc_cursor = excluded.rpc_cursor, last_ledger = excluded.last_ledger, updated_at = excluded.updated_at`,
      )
      .run(contractId, cursor, lastLedger, now());
  }
}

/** Ledger encoded in an RPC event cursor ("<toid>-<index>", ledger = toid >> 32). */
export function cursorLedger(cursor: string): number | undefined {
  const toid = /^(\d+)-/.exec(cursor)?.[1];
  return toid ? Number(BigInt(toid) >> 32n) : undefined;
}
