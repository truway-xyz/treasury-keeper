# Treasury Keeper

A backend service for [Proof of Spend](https://github.com/truway-xyz/soroban-contracts) treasuries on Stellar. It follows a `budget-treasury` contract, turns its events into a queryable budget-execution API, and sends governed transactions exactly once. Contract IDs come only from Caatinga deployment artifacts, so the service keeps working when the contract is upgraded or redeployed.

Built by [Truway](https://truway.xyz) for the Caatinga *Backend, Automation & Agents* bounty.

## What it does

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
