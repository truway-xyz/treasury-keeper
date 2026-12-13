import { loadConfig, resolveNetwork } from "@caatinga/core";

export type ServiceConfig = {
  cwd: string;
  network: string;
  rpcUrl: string;
  networkPassphrase: string;
  dbPath: string;
  port: number;
  pollMs: number;
  startLedger?: number;
  proposer: string;
  approver: string;
  agent?: string;
  geminiKey?: string;
  geminiModel?: string;
  audit?: { payTo: string; price: string; network: string; facilitatorUrl: string };
  keeper: { intervalMs: number; bufferBps: number; minMove: bigint; harvestMin: bigint; refundTo: string | null } | null;
};

/**
 * Network settings come from caatinga.config.ts, the same file ctg uses, so
 * the service and the CLI can never point at different networks. Only
 * runtime knobs come from the environment.
 */
export async function loadServiceConfig(cwd = process.cwd()): Promise<ServiceConfig> {
  const caatinga = await loadConfig({ cwd });
  const network = resolveNetwork(caatinga, process.env.CAATINGA_NETWORK);
  return {
    cwd,
    network: network.name,
    rpcUrl: process.env.RPC_URL ?? network.config.rpcUrl,
    networkPassphrase: network.config.networkPassphrase,
    dbPath: process.env.DB_PATH ?? "data/keeper.db",
    port: Number(process.env.PORT ?? 8787),
    pollMs: Number(process.env.POLL_MS ?? 5000),
    startLedger: process.env.START_LEDGER ? Number(process.env.START_LEDGER) : undefined,
    proposer: process.env.PROPOSER_IDENTITY ?? "truway-admin",
    approver: process.env.APPROVER_IDENTITY ?? "truway-writer",
    /** Stellar CLI identity holding the contract's Agent role. Unset: the agent reviews but never proposes. */
    agent: process.env.AGENT_IDENTITY || undefined,
    geminiKey: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || undefined,
    geminiModel: process.env.GEMINI_MODEL || undefined,
    /** Auditor: x402 paid reports. Testnet default facilitator is x402.org (no key, fees sponsored). */
    audit: process.env.AUDIT_PAY_TO
      ? {
          payTo: process.env.AUDIT_PAY_TO,
          price: process.env.AUDIT_PRICE ?? "$0.01",
          network: network.name === "testnet" ? "stellar:testnet" : "stellar:pubnet",
          facilitatorUrl: process.env.X402_FACILITATOR_URL ?? "https://x402.org/facilitator",
        }
      : undefined,
    /** Yield keeper: on when KEEPER_INTERVAL_MS is set and an agent identity exists. Amounts in base units. */
    keeper: process.env.KEEPER_INTERVAL_MS
      ? {
          intervalMs: Number(process.env.KEEPER_INTERVAL_MS),
          bufferBps: Number(process.env.KEEPER_BUFFER_BPS ?? 1000),
          minMove: BigInt(process.env.KEEPER_MIN_MOVE ?? "10000000"),
          harvestMin: BigInt(process.env.KEEPER_HARVEST_MIN ?? "1000000"),
          refundTo: process.env.KEEPER_REFUND_TO || null,
        }
      : null,
  };
}
