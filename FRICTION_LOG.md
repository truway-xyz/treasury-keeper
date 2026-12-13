# Caatinga Friction Log

Every problem hit while building Treasury Keeper with Caatinga, logged as it happened. Each entry links the raw command output in `logs/`.

**Environment:** macOS (Darwin 27), `ctg` 3.14.2, Stellar CLI 27.0.0, rustc 1.100.1, Node 26.0.0, pnpm 11.4.0, `@stellar/stellar-sdk` 16.4.1.

**Starting point:** an existing Soroban workspace (`truway-xyz/soroban-contracts`) adopted by Caatinga, not a project created with `ctg init`. This is the path most real teams take.

## Summary

| Severity | Count |
|---|---|
| Blocker | 0 |
| High | 2 |
| Medium | 3 |
| Low | 3 |

**Total time lost:** 62 min

## Entries

### F-001: `ctg doctor` reports "blocked" on a project that simply has not deployed yet

- **When:** 2026-12-12 19:57
- **Category:** DX / error message
- **Severity:** medium
- **Command:** `ctg doctor --network testnet --source truway-admin` ([log](logs/20261212-195751-pnpm-ctg-doctor-network-testnet-source-truway-admin.log))
- **What I expected:** a healthy report with a note that no contracts are deployed yet.
- **What happened:** `✗ caatinga.artifacts.json not found or invalid` and `Status: blocked`, with the fix `Run npx ctg init`. Running `ctg init` in an existing workspace would scaffold a template on top of it.
- **Time lost:** 5 min
- **Workaround:** create the file with `@caatinga/core` (see F-002).
- **Suggested fix:** treat a missing artifacts file as "not deployed yet" (warning, not blocker), or offer `ctg init --artifacts-only`.

### F-002: `ctg deploy` refuses to create the artifacts file it is about to write

- **When:** 2026-12-12 19:58
- **Category:** DX / missing feature
- **Severity:** medium
- **Command:** `ctg deploy budget_treasury --network testnet --source truway-admin` ([log](logs/20261212-195814-pnpm-ctg-deploy-budget-treasury-network-testnet-source-truwa.log))
- **What happened:** `CAATINGA_ARTIFACT_NOT_FOUND: caatinga.artifacts.json was not found. Hint: Run ctg init`.
- **Time lost:** 6 min
- **Workaround:** `node -e 'import {createInitialArtifacts, writeArtifacts} from "@caatinga/core"; await writeArtifacts(createInitialArtifacts("treasury-keeper"))'`, then deploy worked first time ([log](logs/20261212-195819-pnpm-ctg-deploy-budget-treasury-network-testnet-source-truwa.log)).
- **Suggested fix:** on first deploy, create the file with `createInitialArtifacts(config.project)`; the function already exists.

### F-003: `deployArgs` cannot express a `Vec<Address>` or read the environment

- **When:** 2026-12-12 19:59
- **Category:** missing feature / docs
- **Severity:** low
- **Command / page:** `caatinga.config.ts`, `deployArgs`
- **What I expected:** a way to pass two admins (`Vec<Address>`), one of them the deploy source and the other a second identity.
- **What happened:** values are `string | number | boolean`, and only `${source.address}` and `${contracts.<name>.contractId}` are interpolated (found by reading `@caatinga/core/dist/index.js`, not the docs). `${env.X}` is left as is.
- **Time lost:** 8 min
- **Workaround:** a template string with a JSON array, `` `["\${source.address}","${process.env.TREASURY_SECOND_ADMIN}"]` ``, which the Stellar CLI accepts for a `Vec`.
- **Suggested fix:** document the placeholder grammar; accept arrays; add `${identity.<name>.address}` so no env var is needed.

### F-004: `dependsOn` is required by the exported type but optional at runtime

- **When:** 2026-12-12 20:02
- **Category:** DX (types)
- **Severity:** low
- **Command:** `tsc --noEmit` ([log](logs/20261212-200214-pnpm-typecheck.log))
- **What happened:** `Property 'dependsOn' is missing ... but required`. The zod schema defaults it to `[]`, so `ctg` itself runs fine; only a typechecked config fails.
- **Time lost:** 2 min
- **Workaround:** `dependsOn: []`.
- **Suggested fix:** export `z.input<typeof ContractConfigSchema>` for `defineConfig`'s parameter instead of `z.output`.

### F-005: in-place upgrades assume a single admin calling `upgrade(wasm)`

- **When:** 2026-12-12 19:50
- **Category:** missing feature (lifecycle)
- **Severity:** high
- **Command / page:** `ctg upgrade`; `upgradeContractInPlace` in `@caatinga/core`
- **What I expected:** a way to upgrade a contract whose upgrade is governed (here: a proposal by one admin, approved by a different one, as public money requires).
- **What happened:** `ctg upgrade` uploads the WASM and invokes `<upgradeMethod>(<wasmArg>)` signed by `--source`. `budget-treasury` has no such function by design: `upgrade` is an `Action` that needs two people. There is also no command to record in `caatinga.artifacts.json` an upgrade that was executed by governance outside `ctg`.
- **Time lost:** 10 min (reading the core source to confirm)
- **Workaround:** `uploadWasm` from `@caatinga/core` to install the code, the service's relayer to propose and approve `Action::Upgrade(hash)`, then `updateArtifact(..., { supersedeReason: "upgrade", upgradeType: "in-place" })` to keep the history honest.
- **Suggested fix:** `ctg upgrade --install-only` (upload and print the hash) plus `ctg artifacts record-upgrade <contract> --wasm-hash <h> --tx <hash>`, which verifies the hash on chain before writing history.

### F-006: bindings are tied to a `frontend` section

- **When:** 2026-12-12 19:58
- **Category:** DX
- **Severity:** low
- **Command:** `ctg deploy`, `ctg status` ([log](logs/20261212-195837-pnpm-ctg-status-network-testnet.log))
- **What happened:** `Bindings skipped (no frontend configured)`, and `ctg status` suggests adding `frontend: { bindingsOutput }`. A backend wants bindings too, but has no frontend.
- **Time lost:** 6 min
- **Workaround:** the service builds its client at runtime with `contract.Client.from()`, keyed by WASM hash. That turned out to be the better design for upgrades anyway: the interface reloads itself when the hash changes.
- **Suggested fix:** a top-level `bindings: { output, target: "node" | "browser" }`.

### F-007: artifacts have no deployment ledger, so an indexer cannot know where to start

- **When:** 2026-12-12 20:03
- **Category:** missing feature (artifacts)
- **Severity:** medium
- **Command / page:** `caatinga.artifacts.json` (format v2)
- **What I expected:** the ledger (or transaction hash) of the deploy next to `deployedAt`, so a backend can start reading events exactly at the contract's birth.
- **What happened:** only an ISO timestamp. With no ledger, the indexer's first run had to scan the whole RPC retention window (120,960 ledgers on testnet) to find the first event of a contract deployed minutes earlier.
- **Time lost:** 10 min
- **Workaround:** start at `getHealth().oldestLedger`, or pass `START_LEDGER` by hand after looking the deploy up in an explorer.
- **Suggested fix:** record `deployLedger` and `deployTxHash` (the Stellar CLI prints both) in every artifact and history entry; same for upgrades.

### F-008: one contract name, one instance: no place for a contract deployed once per tenant

- **When:** 2026-12-13 11:40
- **Category:** missing feature (lifecycle) / design
- **Severity:** high
- **Command / page:** `caatinga.config.ts`, `contracts.<name>`; `caatinga.artifacts.json`
- **What I expected:** a way to say "this WASM is a template; the app deploys many instances of it" (Truway deploys one `budget-treasury` per organization from its backend) and to track which instances run which code version.
- **What happened:** each config entry maps to exactly one contract ID per network. Multi-tenant apps (treasuries, vaults, escrows per user) have no representation: the artifact can hold the code version, but not the fleet, so "upgrade everything still on v0.4" cannot be expressed or checked with `ctg status`.
- **Time lost:** 15 min (designing around it)
- **Workaround:** use the artifact as the **release manifest** (`ctg build` + upload records the WASM hash) and keep the instance list in the app's database; the backend proposes the upgrade to each instance with the hash read from the artifact.
- **Suggested fix:** `kind: "template"` contracts with `ctg upload` (install only, record hash) and an optional `instances` registry that `ctg status` can check for code drift.

## Not Caatinga, but worth knowing (Stellar platform)

- **`inSuccessfulContractCall` is gone from `getEvents`.** Since protocol 23 RPC returns only events of successful calls and omits the field. `@stellar/stellar-sdk` 16.4.1 still types it as `boolean`, so a filter `if (!e.inSuccessfulContractCall)` silently drops every event. Cost: 10 min.
- **Cursor pagination scans a bounded range.** A `getEvents` call returns a cursor at the end of the range it scanned even with zero events; a loop that stops at "fewer events than the limit" falls behind the tip. The ledger is recoverable from the cursor (`toid >> 32`).
- **Retention is read, not assumed:** testnet `getHealth` returned `ledgerRetentionWindow: 120960` (7 days) on 2026-12-13.

## What worked well

- `ctg deploy` against an adopted workspace (WASM in the workspace `target/`, not the crate's) worked first time once the artifacts file existed.
- `ctg read budget_treasury.members` decoded a `Map<Address, Role>` to clean JSON with no bindings.
- The artifact format (v2) is easy to consume from a backend: `readArtifacts()` plus a file watcher is the whole resolver, and `history[]` gives a free revision counter.
