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
  };
}
