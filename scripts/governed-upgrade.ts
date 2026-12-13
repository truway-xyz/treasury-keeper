/**
 * Upgrades a governed contract in place, keeping Caatinga artifacts honest.
 *
 * `ctg upgrade` calls `upgrade(wasm)` signed by one admin. budget-treasury has
 * no such function: an upgrade is a proposal that a second person approves.
 * So this script does what ctg cannot (friction log F-005):
 *   1. installs the new WASM with Caatinga's own uploadWasm,
 *   2. proposes Action::Upgrade(hash) and has the other admin approve it,
 *      through the running service (so the demo shows it surviving),
 *   3. records the upgrade in caatinga.artifacts.json as an in-place upgrade,
 *      after checking the ledger really runs the new hash.
 *
 * Usage: tsx scripts/governed-upgrade.ts [contract] [--api http://127.0.0.1:8787]
 */
import { collectDeploymentMetadata, loadConfig, readArtifacts, resolveNetwork, updateArtifact, uploadWasm, writeArtifacts } from "@caatinga/core";
import { rpc, Address, xdr } from "@stellar/stellar-sdk";

const contract = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "budget_treasury";
const api = process.argv.includes("--api") ? process.argv[process.argv.indexOf("--api") + 1] : "http://127.0.0.1:8787";
const source = process.env.PROPOSER_IDENTITY ?? "truway-admin";
const cwd = process.cwd();

const step = (msg: string, extra: object = {}) => console.log(JSON.stringify({ step: msg, ...extra }));

const config = await loadConfig({ cwd });
const network = resolveNetwork(config, process.env.CAATINGA_NETWORK);
const artifacts = await readArtifacts(cwd);
const current = (artifacts as any).networks[network.name].contracts[contract];
const wasmPath = (config.contracts as any)[contract].wasm;

step("installing WASM with Caatinga", { contract, wasmPath });
const { wasmHash } = await uploadWasm({ wasmPath, network, source, cwd });
step("installed", { wasmHash, current: current.wasmHash });
if (wasmHash === current.wasmHash) {
  step("nothing to do: the contract already runs this code");
  process.exit(0);
}

async function call(path: string, key: string, body?: object) {
  const res = await fetch(`${api}${path}`, {
    method: "POST",
    headers: body ? { "content-type": "application/json", "idempotency-key": key } : { "idempotency-key": key },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as Record<string, unknown>;
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${JSON.stringify(json)}`);
  return json;
}

const proposed = await call("/proposals", `upgrade-${wasmHash.slice(0, 16)}`, { action: { type: "Upgrade", wasmHash } });
const proposalId = JSON.parse(String(proposed.result));
step("proposed by the first admin", { proposalId, tx: proposed.tx_hash });
const approved = await call(`/proposals/${proposalId}/approve`, `approve-upgrade-${wasmHash.slice(0, 16)}`);
step("approved by the second admin", { tx: approved.tx_hash });

// Trust the ledger, not our own bookkeeping: read the executable it runs now.
const server = new rpc.Server(network.config.rpcUrl);
const key = xdr.LedgerKey.contractData(
  new xdr.LedgerKeyContractData({
    contract: new Address(current.contractId).toScAddress(),
    key: xdr.ScVal.scvLedgerKeyContractInstance(),
    durability: xdr.ContractDataDurability.persistent(),
  }),
);
const entry = (await server.getLedgerEntries(key)).entries[0];
const onChain = entry.val.contractData().val().instance().executable().wasmHash().toString("hex");
if (onChain !== wasmHash) throw new Error(`ledger runs ${onChain}, expected ${wasmHash}`);
step("ledger runs the new code", { onChain });

const metadata = await collectDeploymentMetadata({ networkName: network.name, wasmHash, cwd });
const next = updateArtifact(
  artifacts,
  network.name,
  contract,
  { ...current, wasmHash, wasmPath, deployedAt: new Date().toISOString(), metadata },
  { supersedeReason: "upgrade", upgradeType: "in-place", upgradeStrategy: "in-place" },
);
await writeArtifacts(next, cwd);
step("artifact recorded as in-place upgrade", { contract, wasmHash });
