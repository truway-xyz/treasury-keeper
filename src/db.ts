import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

/**
 * One SQLite file holds the indexer cursor, the indexed events and the relayer
 * outbox. Keeping them in the same database lets the indexer store a page of
 * events and advance its cursor in a single transaction: a crash can never
 * leave events stored without the cursor, or the cursor moved past lost events.
 */
export function openDb(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS cursors (
      contract_id TEXT PRIMARY KEY,
      rpc_cursor TEXT,
      last_ledger INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,             -- RPC event id: unique per event on the network
      contract_id TEXT NOT NULL,
      name TEXT NOT NULL,              -- first topic, e.g. payment_executed
      ledger INTEGER NOT NULL,
      closed_at TEXT NOT NULL,
      tx_hash TEXT NOT NULL,
      topics TEXT NOT NULL,            -- JSON
      data TEXT NOT NULL,              -- JSON
      wasm_hash TEXT                   -- code version the event was emitted under, when known
    );
    CREATE INDEX IF NOT EXISTS events_by_name ON events (contract_id, name, ledger);
    CREATE TABLE IF NOT EXISTS gaps (
      contract_id TEXT NOT NULL,
      from_ledger INTEGER NOT NULL,
      to_ledger INTEGER NOT NULL,
      detected_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS outbox (
      idempotency_key TEXT PRIMARY KEY,
      request_hash TEXT NOT NULL,      -- same key with a different body is refused
      method TEXT NOT NULL,
      contract_id TEXT NOT NULL,
      status TEXT NOT NULL,            -- pending | submitted | confirmed | failed
      tx_hash TEXT,
      envelope TEXT,                   -- signed XDR, kept so a crash resends the same transaction
      result TEXT,
      error TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_runs (
      idempotency_key TEXT PRIMARY KEY,
      agent TEXT NOT NULL,
      subject TEXT NOT NULL,
      decision TEXT NOT NULL,          -- propose | flag | hold
      summary TEXT NOT NULL,
      entry TEXT NOT NULL,             -- the exact JSON that was hashed
      logbook_hash TEXT NOT NULL,      -- sha256 of canonical(entry); sent on chain as payment_ref
      proposal_key TEXT,               -- outbox key when the agent proposed
      created_at TEXT NOT NULL
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS keeper_runs (
      run_key TEXT PRIMARY KEY,        -- yield:<project>:<source>:<UTC day>:<n>
      project TEXT NOT NULL,
      source TEXT NOT NULL,
      vault TEXT NOT NULL,
      vault_wasm TEXT,                 -- vault code the run saw (changes after an upgrade)
      state TEXT NOT NULL,             -- figures read from the contracts
      plan TEXT NOT NULL,              -- steps and their basis
      results TEXT NOT NULL,           -- outbox key / tx hash / error per step
      logbook_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  // Added with the auditor: which project a receipts review belongs to.
  const cols = db.prepare("PRAGMA table_info(agent_runs)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "project")) db.exec("ALTER TABLE agent_runs ADD COLUMN project TEXT");
  return db;
}

export const now = () => new Date().toISOString();
