import { existsSync } from "node:fs";
import { rpc } from "@stellar/stellar-sdk";

// Runtime settings from .env when present (never secrets: keys stay in the Stellar CLI keychain).
if (existsSync(".env")) process.loadEnvFile(".env");
import { buildApi } from "./api.js";
import { ArtifactResolver } from "./artifacts.js";
import { loadServiceConfig } from "./config.js";
import { openDb } from "./db.js";
import { Indexer } from "./indexer.js";
import { YieldKeeper } from "./keeper.js";
import { Relayer } from "./relayer.js";
import { geminiJudge } from "./agents/gemini.js";
import { signerFromKeychain, type Signer } from "./signer.js";

const log = (msg: string, extra: object = {}) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }, (_k, v) => (v instanceof Error ? v.message : v)));

const cfg = await loadServiceConfig();
const db = openDb(cfg.dbPath);
const resolver = new ArtifactResolver(cfg.cwd, cfg.network);
for (const c of await resolver.load()) log("contract resolved from artifacts", c.after);
resolver.watch();

const server = new rpc.Server(cfg.rpcUrl, { allowHttp: cfg.rpcUrl.startsWith("http://") });
const relayer = new Relayer(db, server, resolver, cfg, log);
const indexer = new Indexer(db, server, resolver, {
  intervalMs: cfg.pollMs,
  contracts: ["budget_treasury", "reserve_vault"],
  startLedger: cfg.startLedger,
});

resolver.on("change", (change) => {
  log(`artifact ${change.kind}`, { contract: change.after.name, before: change.before, after: change.after });
  relayer.invalidate(); // next call loads the interface of the new code
});
resolver.on("error", (error) => log("artifact file unreadable, keeping last good IDs", { error }));

indexer.on("event", (e) => {
  log("event", { name: e.name, ledger: e.ledger, tx: e.txHash });
  if (e.name === "contract_upgraded") {
    const hash = (e.data as { wasm_hash: string }).wasm_hash;
    const known = resolver.get("budget_treasury").wasmHash;
    relayer.invalidate();
    log("contract upgraded on the ledger", {
      wasmHash: hash,
      artifactWasmHash: known,
      artifactInSync: hash === known,
    });
  }
});
indexer.on("retry", (r) => log("rpc retry", { op: r.op, attempt: r.attempt, delayMs: r.delayMs, error: r.error }));
indexer.on("failure", (error) => log("indexer degraded, will resume from stored cursor", { error }));
indexer.on("gap", (g) => log("retention gap recorded", g));

const lazy = (identity: string) => {
  let s: Signer | undefined;
  return () => (s ??= signerFromKeychain(identity, cfg.networkPassphrase));
};
const agentSigner = cfg.agent ? lazy(cfg.agent) : undefined;
const keeper =
  agentSigner && resolver.all().some((c) => c.name === "reserve_vault")
    ? new YieldKeeper(db, resolver, relayer, agentSigner, {
        bufferBps: cfg.keeper?.bufferBps ?? 1000,
        minMove: cfg.keeper?.minMove ?? 10_000_000n,
        harvestMin: cfg.keeper?.harvestMin ?? 1_000_000n,
        refundTo: cfg.keeper?.refundTo ?? null,
      }, log)
    : undefined;
const app = buildApi({ keeper, audit: cfg.audit, db, resolver, indexer, relayer, signers: { proposer: lazy(cfg.proposer), approver: lazy(cfg.approver), agent: agentSigner },
  judge: cfg.geminiKey ? geminiJudge({ apiKey: cfg.geminiKey, model: cfg.geminiModel }) : undefined,
});

for (const r of await relayer.recover()) log("recovered in-flight submission", { key: r.idempotency_key, status: r.status });
indexer.start();
if (keeper && cfg.keeper) {
  keeper.start(cfg.keeper.intervalMs);
  log("yield keeper running", { intervalMs: cfg.keeper.intervalMs, vault: resolver.get("reserve_vault").contractId });
}
await app.listen({ port: cfg.port, host: "127.0.0.1" });
log("treasury-keeper listening", { port: cfg.port, network: cfg.network, rpc: cfg.rpcUrl });

const shutdown = async (signal: string) => {
  log("shutting down", { signal });
  indexer.stop();
  keeper?.stop();
  resolver.close();
  await app.close();
  db.close();
  process.exit(0);
};
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGHUP", () => log("SIGHUP ignored: the service keeps running"));
