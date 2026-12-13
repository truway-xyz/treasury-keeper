import { EventEmitter } from "node:events";
import { watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { readArtifacts } from "@caatinga/core";

/**
 * The single source of contract IDs. Nothing else in the service knows an ID:
 * every component asks the resolver, and the resolver reads
 * caatinga.artifacts.json, the file `ctg deploy` and `ctg upgrade` write.
 *
 * The file is watched. When it changes the resolver tells subscribers what
 * kind of change it was, because they react differently:
 *  - "upgrade": same contract ID, new WASM hash. State is kept; the indexer
 *    keeps its cursor and the relayer reloads the contract interface.
 *  - "redeploy": a different contract ID. It is a new contract with new state,
 *    so the indexer starts a separate cursor for it.
 */
export type ContractRef = {
  network: string;
  name: string;
  contractId: string;
  wasmHash: string;
  deployedAt: string;
  /** Number of superseded entries in the artifact history: a cheap version counter. */
  revision: number;
};

export type ArtifactChange = {
  kind: "upgrade" | "redeploy" | "added";
  before?: ContractRef;
  after: ContractRef;
};

type RawContract = {
  contractId: string;
  wasmHash: string;
  deployedAt: string;
  history?: unknown[];
};

export class ArtifactResolver extends EventEmitter {
  private refs = new Map<string, ContractRef>();
  private watcher?: FSWatcher;
  private debounce?: NodeJS.Timeout;

  constructor(private readonly cwd: string, private readonly network: string) {
    super();
  }

  async load(): Promise<ArtifactChange[]> {
    const artifacts = (await readArtifacts(this.cwd)) as {
      networks: Record<string, { contracts: Record<string, RawContract> }>;
    };
    const contracts = artifacts.networks?.[this.network]?.contracts ?? {};
    const changes: ArtifactChange[] = [];
    for (const [name, raw] of Object.entries(contracts)) {
      const after: ContractRef = {
        network: this.network,
        name,
        contractId: raw.contractId,
        wasmHash: raw.wasmHash,
        deployedAt: raw.deployedAt,
        revision: raw.history?.length ?? 0,
      };
      const before = this.refs.get(name);
      this.refs.set(name, after);
      if (!before) changes.push({ kind: "added", after });
      else if (before.contractId !== after.contractId) changes.push({ kind: "redeploy", before, after });
      else if (before.wasmHash !== after.wasmHash) changes.push({ kind: "upgrade", before, after });
    }
    return changes;
  }

  /** Throws instead of guessing: a missing contract is a configuration error. */
  get(name: string): ContractRef {
    const ref = this.refs.get(name);
    if (!ref) {
      throw new Error(
        `Contract "${name}" is not in caatinga.artifacts.json for network "${this.network}". Run ctg deploy ${name} --network ${this.network}.`,
      );
    }
    return ref;
  }

  all(): ContractRef[] {
    return [...this.refs.values()];
  }

  watch(): void {
    const file = join(this.cwd, "caatinga.artifacts.json");
    // Editors and ctg replace the file (rename), so watch the directory entry
    // and debounce the burst of events a single write produces.
    this.watcher = watch(file, () => {
      clearTimeout(this.debounce);
      this.debounce = setTimeout(() => void this.reload(), 300);
    });
  }

  private async reload(): Promise<void> {
    try {
      const changes = await this.load();
      for (const change of changes) this.emit("change", change);
    } catch (error) {
      // A half-written file is not fatal: keep the last good IDs and wait for
      // the next write.
      this.emit("error", error);
    } finally {
      // fs.watch can lose the inode after a rename; re-arm it.
      this.watcher?.close();
      this.watch();
    }
  }

  close(): void {
    clearTimeout(this.debounce);
    this.watcher?.close();
  }
}
