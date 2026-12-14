# Treasury Keeper · Caatinga Bounty 4 (Backend, Automation & AI Agents)

## Summary

**Treasury Keeper is a backend service and AI agent runtime that operates Soroban contracts deployed with Caatinga, resolves every contract ID from Caatinga's versioned artifacts, and keeps working through a live contract upgrade.** It is built for a real product: Truway, which brings audit and accounting to company budgets and blockchain programs: every payment tied to a budget line and a chart-of-accounts code, checked by an AI agent and approved by two people.

### How it meets the bounty

| Bounty rule | What we built and proved on testnet |
|---|---|
| Deploy with Caatinga | `budget_treasury` and `reserve_vault` deployed with `ctg build` and `ctg deploy`; config and `caatinga.artifacts.json` are in the repo |
| Resolve IDs from artifacts, never hardcoded | The service reads `caatinga.artifacts.json` and watches it. A change is classified as upgrade, redeploy or new contract, and clients reload with no restart. Truway's API uses the same file as its release manifest, replacing a hardcoded WASM hash |
| Keep operating after an upgrade | The treasury went from v0.4 to v0.5 through a two-person proposal **while the service was running**. The indexer caught `contract_upgraded`, reloaded its clients, confirmed the artifact was in sync, and every budget line survived |
| Errors, retries, idempotency | Idempotency keys with request hashing, the signed envelope stored before sending, reconciliation of in-flight transactions after a crash, retries with jittered backoff only on transient errors, and contract errors mapped to clear HTTP codes |
| Safe key handling | Signing keys never touch the repo or the process environment: they are read from the Stellar CLI keychain at signing time. Agent and demo keys are AES-256-GCM encrypted, testnet only, and refused on mainnet. `.env`, data and raw recordings are git-ignored |
| Runnable backend | `pnpm install && pnpm dev` (Fastify, Node 22+, SQLite) with `/health`, events, budget lines and governed proposal endpoints; instructions in the README |

### Features

- **Event indexer with a queryable API.** It follows the ledger with cursor paging, detects gaps when data falls outside RPC retention, deduplicates by event ID, and rebuilt full state from an empty database in about 20 seconds.
- **Exactly-once relayer.** A replayed request returns the stored result, the same key with a different body is rejected (422), and a double approval returns the contract's own error (409).
- **Governed upgrades.** `ctg upgrade` assumes one admin, so we added a script that installs the WASM with Caatinga's core, has one admin propose and a second approve, verifies the code running on the ledger, and only then records the upgrade in the artifacts.
- **AI agents with on-chain limits.** Contract v0.5 adds an Agent role: an agent can only propose the actions it was granted, within a daily cap the contract enforces, and can never approve. A person grants the role through a proposal that a second admin approves.
- **Receipts agent (live in Truway's backend).** It reads the remaining budget from the ledger, checks duplicate receipts, the Colombian tax ID check digit and invoice dates, and asks Gemini whether the purchase fits the budget line. It proposes the expense with its own key only when everything passes; otherwise it flags it with reasons for a person. Every decision is stored in a logbook with its SHA-256 hash. **AI proposes, humans dispose.**
- **Reserve with returns.** An allow-listed SEP-56 vault with a per-vault cap, so idle budget cash can earn returns that are booked separately and refunded to whoever funded the program.

### Failure handling evidence

- The upgrade script crashed mid-run on our own bug. The rerun reused the same proposal through its idempotency key, and no duplicate was created.
- The agent flagged an expense above the on-chain balance instead of proposing it.
- Every command's raw output is committed in `logs/` with its exit code and duration.

### Caatinga friction

We logged **10 friction points** as they happened (2 high, 5 medium, 3 low, **82 minutes lost**), each linked to its raw log:

- **High:** `ctg upgrade` assumes a single admin calling `upgrade()`, so multisig or DAO-governed contracts cannot use it (F-005). One contract name maps to one instance, with no way to model a contract deployed once per tenant (F-008).
- **Medium:** `doctor` and `deploy` require an artifacts file that nothing creates; `deployArgs` has no environment placeholders; `ctg status` hides local WASM drift that `ctg inspect` shows; a governed upgrade had to be assembled from core functions.
- **What worked:** the core exports compose cleanly. A governed upgrade needed no private APIs, and artifacts v2 plus a file watcher is a complete release resolver.

Each entry proposes a fix, for example `ctg upload`, `ctg upgrade --record-only`, and template contracts with an instances registry.

## Links

- Repository: https://github.com/truway-xyz/treasury-keeper
- Video: (pending)
- Friction log: https://github.com/truway-xyz/treasury-keeper/blob/main/FRICTION_LOG.md
- Contracts v0.5: https://github.com/truway-xyz/soroban-contracts/tree/feat/treasury-v05-agents
- Agent proposal on testnet: https://stellar.expert/explorer/testnet/tx/e9ad40a7872d0bea711e03bf7dae9b7d631026da7acf9fa1737cc4212aab194a
- Treasury contract (testnet): https://stellar.expert/explorer/testnet/contract/CBMXLPGYYDZCVSZKJ7YB4FJJXFQU3YMMTFPKG2E54LRB6U3SFCRITO4D
- Reserve vault (testnet): https://stellar.expert/explorer/testnet/contract/CD2MUFXVARSWDFTYIYXH35BXHEIZKUSXG2AML7PJFP7M655FZCVU6R6W
- Truway: https://truway.xyz · App: https://app.truway.xyz · Docs: https://github.com/truway-xyz/docs

## Attachments

- `treasury-keeper-slides.pdf`
- `caatinga-friction-log.pdf`
