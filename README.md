<p align="center">
  <img src="docs/assets/truway.svg" alt="Truway" height="44">
  &nbsp;&nbsp;&nbsp;
  <img src="docs/assets/caatinga.png" alt="Caatinga" height="52">
</p>

# Treasury Keeper

**A backend and AI agents for audited budget treasuries on Soroban (company budgets and blockchain programs), deployed and versioned with Caatinga, shipped as an update to [Truway](https://truway.xyz).**

Entry for the Caatinga *Backend, Automation & Agents* bounty.

| | |
|---|---|
| Video (3 min) | Coming soon: narrated walkthrough with live terminal and app footage |
| Slides | [`submission/treasury-keeper-slides.pdf`](submission/treasury-keeper-slides.pdf) |
| Friction log | [`FRICTION_LOG.md`](FRICTION_LOG.md) · [PDF](submission/caatinga-friction-log.pdf) |
| Contracts (v0.5) | [`truway-xyz/soroban-contracts` @ `feat/treasury-v05-agents`](https://github.com/truway-xyz/soroban-contracts/tree/feat/treasury-v05-agents) |

## How it meets the bounty

| Rule | Evidence |
|---|---|
| Deploy at least one contract with Caatinga | `budget_treasury` and `reserve_vault` deployed with `ctg build` + `ctg deploy`. Config: [`caatinga.config.ts`](caatinga.config.ts). Artifacts: [`caatinga.artifacts.json`](caatinga.artifacts.json) |
| Resolve contract IDs from artifacts | [`src/artifacts.ts`](src/artifacts.ts) reads and watches the artifacts file and classifies each change as upgrade, redeploy or new contract. No contract ID lives in code or `.env` |
| Keep operating after an upgrade | The testnet treasury went from v0.4 to v0.5 through a two-person proposal **while the service was running**: [`scripts/governed-upgrade.ts`](scripts/governed-upgrade.ts), [approval transaction](https://stellar.expert/explorer/testnet/tx/62d73fcc0b3ca0d4aef23129c1a05a7614c5c9f12fee5f0602a8a4fa40f404d2), [run log](logs/20261212-212927-pnpm-s-upgrade-governed.log) |
| Errors, retries, idempotency | [`src/relayer.ts`](src/relayer.ts) (idempotency keys, write-ahead envelope, crash reconciliation) and [`src/retry.ts`](src/retry.ts) (transient-only retries with jittered backoff). See [Failure handling](#failure-handling) |
| Safe key handling | Keys stay in the Stellar CLI keychain. See [Key management](#key-management) |
| Runnable backend | See [Run it](#run-it) |

## Live on testnet

| What | Link |
|---|---|
| Treasury of the demo program (`budget_treasury`, v0.5) | [`CB5BLBA3…B2MNL`](https://stellar.expert/explorer/testnet/contract/CB5BLBA3NGFIK7LWPCQROUJWVNIQIGJM4XWQX7ZVCNCFS7MILQPB2MNL) |
| Reserve vault (SEP-56) | [`CBXFJDFN…THSWV`](https://stellar.expert/explorer/testnet/contract/CBXFJDFNHTB2OVLPJDZCST7QVZ64EUI42ZZHRQKRX24RHTMUVEMTHSWV) |
| Upgrade from v0.4 to v0.5 on the first treasury (`CBMXLPGY…ITO4D`) | see the row below |
| Upgrade approved by the second admin | [`62d73fcc…`](https://stellar.expert/explorer/testnet/tx/62d73fcc0b3ca0d4aef23129c1a05a7614c5c9f12fee5f0602a8a4fa40f404d2) |
| Receipts agent proposing an expense with its own key | [`e9ad40a7…`](https://stellar.expert/explorer/testnet/tx/e9ad40a7872d0bea711e03bf7dae9b7d631026da7acf9fa1737cc4212aab194a) |

## AI agents: they propose, people approve

Contract v0.5 adds an **Agent** role. An agent has its own key, may only propose the actions it was granted, within a daily cap the contract enforces, and its signature is refused on `approve`. Granting the role is itself a proposal that a second admin approves.

The **receipts agent** runs inside Truway's backend. For each expense it:

1. reads the remaining budget of the line from the ledger,
2. checks duplicate receipts, the Colombian tax ID check digit and the invoice date,
3. asks Gemini whether the purchase fits the budget line,
4. proposes the expense with its own key only if everything passes; otherwise it flags it with reasons for a person.

Each decision is stored with the SHA-256 of its canonical JSON (its logbook hash).

## Failure handling

| Scenario | Result |
|---|---|
| Same request replayed with the same `Idempotency-Key` | Stored result returned, no second transaction |
| Same key, different body | `422` |
| Approving twice | `409` with the contract error `InvalidState` |
| Indexer started on an empty database | Full state rebuilt in about 20 s, no duplicates |
| Upgrade script crashed mid-run, then rerun | Same proposal reused, no duplicate ([log](logs/20261212-212911-pnpm-s-upgrade-governed.log)) |
| Expense above the on-chain balance | Flagged by the agent, not proposed |
| Liquor charged to the transport line, wrong NIT check digit | Gemini: `inconsistent`; the agent flags it with three reasons and proposes nothing |
| The AI model is unavailable (`503`) | The receipts agent holds the invoice for a person; it never proposes without its review |

Every command's raw output is in [`logs/`](logs/) with its exit code and duration.

### Real bugs found while running the demo, and their fixes

Every redeploy restarts proposal ids at 1, and the demo redeployed five times. That exposed bugs that unit tests did not:

| What happened | Cause | Fix |
|---|---|---|
| `/proposals/open` showed proposal 11 of an old contract as open on the new one | The outbox join matched on proposal id only | Scope every lookup by `contract_id` ([`src/api.ts`](src/api.ts)) |
| An approval in Truway did nothing | Its idempotency key was `approve-13`; proposal 13 of an older contract had used it, so the relayer replayed the old result | The key carries the treasury contract id |
| The keeper ignored new returns | Its run key hashed only the fund state, and the second invest, earn, harvest cycle reached exactly the same numbers | The run key also carries the latest indexed event ([`src/keeper.ts`](src/keeper.ts)) |
| A refund proposal failed on the ledger | The keeper and a person created proposals at the same moment; both were simulated with the same next id | A ledger failure without a contract error is simulated again and resent under the same key, up to three times ([`src/relayer.ts`](src/relayer.ts)) |
| The keeper proposed investing before all budget lines existed | Funds arrived before the budget was complete | Humans rejected it; the setup now funds last ([`scripts/demo-setup.sh`](scripts/demo-setup.sh)) |

## Caatinga friction

10 entries (2 high, 5 medium, 3 low), 82 minutes lost. The two high ones: `ctg upgrade` assumes a single admin calling `upgrade()` (F-005), and one contract name maps to one instance, with no model for a contract deployed per tenant (F-008). Full log with suggested fixes: [`FRICTION_LOG.md`](FRICTION_LOG.md).

## Service components

| Component | Role |
|---|---|
| `ArtifactResolver` | Reads `caatinga.artifacts.json` and watches it. A new WASM hash under the same ID is an **upgrade** (state kept); a new ID is a **redeploy** (new cursor). No contract ID lives in code or `.env`. |
| `Indexer` | Follows contract events through Soroban RPC. Persistent cursor, retention window read from `getHealth`, gaps recorded instead of hidden, page and cursor stored in one transaction, events keyed by RPC id (replays never duplicate). |
| `Relayer` | Submits `propose` / `approve` / `reject` once per `Idempotency-Key`. The signed envelope is stored before the first send, so a crash resends the same transaction or confirms it by hash. Only transient errors are retried; contract rejections are final. The contract interface is loaded from the network per WASM hash, so new methods appear after an upgrade without a restart. |
| API | `/health`, `/contracts`, `/events`, `/treasury/lines` (budget, paid, remaining per line), `/treasury/journal` (journal with chart-of-accounts codes), `/proposals`, `/proposals/:id/approve`, `/proposals/:id/reject`, `/outbox/:key`. |

## Run it

Requirements: Node 22.13+, pnpm, Rust with `wasm32v1-none`, Stellar CLI 23+.

```bash
git clone --recurse-submodules https://github.com/truway-xyz/treasury-keeper
cd treasury-keeper
pnpm install

# Two identities in the Stellar CLI keychain: one proposes, the other approves.
stellar keys generate truway-admin --network testnet --fund
stellar keys generate truway-writer --network testnet --fund

cp .env.example .env
export TREASURY_SECOND_ADMIN=$(stellar keys address truway-writer)

pnpm deploy        # ctg build + ctg deploy; writes caatinga.artifacts.json
pnpm start         # http://127.0.0.1:8787
```

The committed `caatinga.artifacts.json` points at the testnet instance used in the demo. `pnpm start` works against it directly; deploy your own to send transactions.

```bash
curl -s localhost:8787/health
curl -s -X POST localhost:8787/proposals \
  -H 'content-type: application/json' -H 'Idempotency-Key: budget-001' \
  -d '{"action":{"type":"SetBudget","project":"Programme A","line":"Supplies","source":"Funder X","chart":"CO_PUC","account":"510506","currency":"USDC","amount":"50000000000"}}'
curl -s -X POST localhost:8787/proposals/1/approve -H 'Idempotency-Key: approve-001'
curl -s localhost:8787/treasury/lines
```

## Key management

- Secret keys never touch this repository, `.env` or the database. They live in the Stellar CLI keychain and are read by identity name (`PROPOSER_IDENTITY`, `APPROVER_IDENTITY`) at first use, held in memory only.
- The two roles are separate identities: the contract refuses self-approval, and the service never holds a key that could do both.
- `.env.example` contains public values only. `.env`, `data/` and service output are git-ignored.
- In production the `Signer` interface (`src/signer.ts`) is backed by a KMS or HSM; nothing else changes.

## Tests

```bash
pnpm test        # retry policy, idempotency, event storage, action encoding
pnpm typecheck
```

## Caatinga

- Config: [`caatinga.config.ts`](caatinga.config.ts). The contract source is the `truway-xyz/soroban-contracts` submodule under `vendor/`.
- Artifacts: [`caatinga.artifacts.json`](caatinga.artifacts.json).
- Friction log: [`FRICTION_LOG.md`](FRICTION_LOG.md), with raw command output in [`logs/`](logs/).

## License

Apache-2.0
