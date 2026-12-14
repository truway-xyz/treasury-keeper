<p align="center">
  <img src="docs/assets/truway.svg" alt="Truway" height="44">
  &nbsp;&nbsp;&nbsp;
  <img src="docs/assets/caatinga.png" alt="Caatinga" height="52">
</p>

<h1 align="center">Treasury Keeper</h1>

<p align="center">
<b>Backend and AI agents for audited budget treasuries on Soroban.</b><br>
Every payment goes through a budget line, an accounting code, an AI check and two human approvals.<br>
Deployed and versioned with Caatinga. Shipped as an update to <a href="https://truway.xyz">Truway</a>.
</p>

<p align="center">
Entry for the Caatinga bounty <b>Backend, Automation & AI Agents</b>
</p>

<p align="center">
  <a href="https://youtu.be/YADILWoXOgM"><img src="docs/assets/demo-teaser.gif" alt="Treasury Keeper demo highlights" width="760"></a><br>
  <sub>Highlights. The full demo with sound plays below (2:58), also on <a href="https://youtu.be/YADILWoXOgM">YouTube</a>.</sub>
</p>

https://github.com/user-attachments/assets/ecf8cc35-f51a-4774-8b2c-96d1e7199c45

| Deliverable | Where |
|---|---|
| Demo video (2:58, narrated) | [youtu.be/YADILWoXOgM](https://youtu.be/YADILWoXOgM) · file [`submission/treasury-keeper-demo.mp4`](submission/treasury-keeper-demo.mp4) |
| Slides | [`submission/treasury-keeper-slides.pdf`](submission/treasury-keeper-slides.pdf) · source [`docs/slides.html`](docs/slides.html) |
| Friction log | [`FRICTION_LOG.md`](FRICTION_LOG.md) · [PDF](submission/caatinga-friction-log.pdf) |
| Caatinga config and artifacts | [`caatinga.config.ts`](caatinga.config.ts) · [`caatinga.artifacts.json`](caatinga.artifacts.json) |
| Upgrade demo | [Hot swap through upgrades and redeploys](#4-caatinga-hot-swap-through-upgrades-and-redeploys) |
| Failure evidence | [Failure handling](#7-failure-handling-shown-not-claimed) · raw output in [`logs/`](logs/) |
| Run it | [Quick start](#9-run-it) |
| Contracts (v0.5) | [`truway-xyz/soroban-contracts` @ `feat/treasury-v05-agents`](https://github.com/truway-xyz/soroban-contracts/tree/feat/treasury-v05-agents) (git submodule under `vendor/`) |

---

## Contents

1. [Why this exists](#1-why-this-exists)
2. [What it does](#2-what-it-does)
3. [Architecture](#3-architecture)
4. [Caatinga: hot swap through upgrades and redeploys](#4-caatinga-hot-swap-through-upgrades-and-redeploys)
5. [The four bounty project types, in one service](#5-the-four-bounty-project-types-in-one-service)
6. [AI agents: they propose, people approve](#6-ai-agents-they-propose-people-approve)
7. [Failure handling, shown not claimed](#7-failure-handling-shown-not-claimed)
8. [The demo](#8-the-demo)
9. [Run it](#9-run-it)
10. [API and MCP reference](#10-api-and-mcp-reference)
11. [Key management](#11-key-management)
12. [Caatinga friction log](#12-caatinga-friction-log)
13. [Live on testnet](#13-live-on-testnet)
14. [Tests](#14-tests)
15. [Path to mainnet](#15-path-to-mainnet)

---

## 1. Why this exists

Organizations lose **5% of their revenue to fraud** every year, and **more than half** of those frauds happen because internal controls were missing or bypassed ([ACFE, *Occupational Fraud 2026: A Report to the Nations*](https://www.acfe.com/en-us/-/media/files/acfe/pdfs/rttn/2026/2026-report-to-the-nations.pdf)). Finance usually sees spending at month end, invoice by invoice, long after the money left.

Blockchain programs have the same problem with more money in motion: grants paid by milestone, contract audits, hackathons, infrastructure. The ledger shows that money moved; it does not show that it moved **within a budget, against a valid invoice, approved by the right people**.

**Market**

| Level | Size | What it measures | Source |
|---|---|---|---|
| TAM | **USD 25B** (2025) | Audit software (USD 3.4B, growing 12% a year) plus accounting software (USD 21.6B) | [Global Market Insights, Audit Software Market 2026 to 2035](https://www.gminsights.com/industry-analysis/audit-software-market) (Nov 2026) · [Mordor Intelligence, Accounting Software Market](https://www.mordorintelligence.com/industry-reports/accounting-software-market/market-size) (Sep 2026) |
| SAM | **USD 14.6B** | Value held in DAO and protocol treasuries that need budget controls and audits | DeepDAO data, via [Cryptopolitan](https://www.cryptopolitan.com/crypto-crash-hits-dao-reserves-crash/) (Apr 2025) |
| SOM | **about USD 18M** under management in 3 years | Latin America handles 6.3% of global crypto activity (USD 593.8B of USD 9.4T), so about USD 0.92B of that treasury value; we assume a **2% capture** | [Chainalysis 2026, Latin America](https://www.chainalysis.com/blog/latin-america-crypto-adoption-2026/) · [Chainalysis 2026 Global Adoption Index](https://www.chainalysis.com/blog/2026-global-crypto-adoption-index/); the 2% is our assumption |

Market reports are cited from their public summary pages; the full reports are paywalled.

## 2. What it does

Treasury Keeper runs a budget as a Soroban contract (`budget-treasury`) and operates it from a backend:

- **Budget lines with accounting codes.** Each line carries a chart-of-accounts code (Colombian PUC in the demo), a currency and an amount. Payments can never exceed a line.
- **An AI receipts agent** reads each invoice and checks the line balance on the ledger, duplicates, the tax ID check digit, the invoice date and whether the purchase fits the line. It proposes the payment only when everything passes; otherwise it flags the expense with its reasons for a person.
- **Two people approve.** The contract refuses self-approval, and the agent's signature is refused on any approval.
- **Idle cash earns yield within limits.** A yield keeper agent moves cash above committed lines plus a 10% buffer into a SEP-56 reserve vault, capped on chain at 80%, harvests returns, books them apart from the budget and recommends refunding them to whoever funded the program. People approve every move.
- **Auditors buy a sealed report** per program over x402: lines, receipts, agent decisions, reserve moves and findings, sealed with the SHA-256 of its canonical JSON.
- **Every contract ID comes from Caatinga's artifacts**, and the service keeps working through contract upgrades and redeploys without a restart.

## 3. Architecture

```mermaid
flowchart LR
  subgraph toolchain["Caatinga toolchain"]
    CFG["caatinga.config.ts"] --> CTG["ctg build / ctg deploy"]
    CTG --> ART[("caatinga.artifacts.json<br/>contract IDs and WASM hashes")]
  end

  subgraph service["treasury-keeper (one Node service)"]
    RES["ArtifactResolver<br/>fs.watch: upgrade or redeploy"]
    IDX["Indexer<br/>cursor, gap detection"]
    REL["Relayer<br/>idempotency keys, outbox"]
    KEEP["Yield keeper agent<br/>10% buffer, 80% cap"]
    AUD["x402 auditor<br/>sealed reports"]
    API["HTTP API and MCP"]
    DB[("SQLite<br/>events, outbox, runs")]
    KEYS["Signer<br/>Stellar CLI keychain"]
  end

  subgraph chain["Stellar testnet (Soroban)"]
    BT["budget_treasury v0.5"]
    RV["reserve_vault (SEP-56)"]
  end

  subgraph truway["Truway app"]
    RA["Receipts agent"]
    PPL["People approve"]
  end

  ART --> RES
  RES --> IDX & REL & KEEP & AUD
  IDX --> DB
  REL --> DB
  KEEP --> REL
  REL --> KEYS
  KEYS --> BT
  BT <--> RV
  IDX -. events .- BT
  API --> REL & AUD & KEEP
  RA -->|propose| API
  PPL -->|approve| API
  AUD -->|paid over x402| AUDITOR["Auditor or agent"]
```

| Component | File | What it guarantees |
|---|---|---|
| `ArtifactResolver` | [`src/artifacts.ts`](src/artifacts.ts) | Reads and watches `caatinga.artifacts.json`. A new WASM hash under the same ID is an **upgrade** (state kept); a new ID is a **redeploy** (new cursor). No contract ID lives in code or `.env`. |
| `Indexer` | [`src/indexer.ts`](src/indexer.ts) | Follows contract events through Soroban RPC. Persistent cursor, retention window read from `getHealth`, gaps recorded instead of hidden, page and cursor stored in one transaction, events keyed by RPC id so replays never duplicate. |
| `Relayer` | [`src/relayer.ts`](src/relayer.ts) · [`src/retry.ts`](src/retry.ts) | Sends each transaction once per `Idempotency-Key`. The signed envelope is stored before the first send, so a crash resends the same transaction or confirms it by hash. Only transient errors are retried, with jittered backoff; contract rejections are final. A ledger failure caused by a race is simulated again and resent under the same key. The contract interface is loaded per WASM hash, so new methods appear after an upgrade without a restart. |
| Yield keeper | [`src/keeper.ts`](src/keeper.ts) · [`src/agents/yield.ts`](src/agents/yield.ts) | Plans invest, harvest and refund from on-chain state, proposes through the relayer, and stores each run with its logbook hash. |
| Receipts agent | [`src/agents/receipts.ts`](src/agents/receipts.ts) · [`src/agents/nit.ts`](src/agents/nit.ts) · [`src/agents/gemini.ts`](src/agents/gemini.ts) | Deterministic checks first, then an LLM judgement. Proposes only when every hard check passes. |
| Auditor | [`src/audit.ts`](src/audit.ts) · [`src/buyer.ts`](src/buyer.ts) | Builds the program report from indexed events, seals it, and sells it per request over x402. |
| API and MCP | [`src/api.ts`](src/api.ts) · [`src/mcp.ts`](src/mcp.ts) | Fastify HTTP API and an MCP server for agents. |
| Signer | [`src/signer.ts`](src/signer.ts) | Loads keys by identity name from the Stellar CLI keychain, in memory only. |

**Contracts** ([`vendor/soroban-contracts`](https://github.com/truway-xyz/soroban-contracts/tree/feat/treasury-v05-agents)):

- `budget-treasury` v0.5: multi-admin governance (propose, approve, reject), budget lines with chart-of-accounts codes, payments that cannot exceed a line, an **Agent** role with an allow-list of actions and a daily cap, allow-listed reserve vaults with a per-vault cap, returns booked apart and refunded by proposal.
- `reserve-vault`: a SEP-56 tokenized vault for the reserve. Testnet only; on mainnet the treasury points at an audited strategy vault.

## 4. Caatinga: hot swap through upgrades and redeploys

Caatinga is the release system. `ctg build` and `ctg deploy` write every contract ID and WASM hash to [`caatinga.artifacts.json`](caatinga.artifacts.json); the service reads nothing else.

**Governed upgrade, same ID.** The treasury went from v0.4 to v0.5 through a two-person proposal while the service was running: one admin proposed, a second approved ([script](scripts/governed-upgrade.ts), [approval transaction](https://stellar.expert/explorer/testnet/tx/62d73fcc0b3ca0d4aef23129c1a05a7614c5c9f12fee5f0602a8a4fa40f404d2), [run log](logs/20261212-212927-pnpm-s-upgrade-governed.log)). The resolver saw the new WASM hash under the same ID, kept the indexer cursor and reloaded the client.

**Redeploys, new IDs, no restart.** For the demo the treasury and vault were redeployed five more times with `ctg deploy --force`, each time with the service running. The resolver classified each change as a redeploy, started a new cursor and switched every component to the new contracts. From [`logs/service.out`](logs/) on 2026-12-14 (UTC), same process:

```
06:17:44  artifact redeploy  reserve_vault    CBXFJDFN… → CBNQGDCD…  revision 5
06:17:54  artifact redeploy  budget_treasury  CB5BLBA3… → CDNRVCAT…  revision 6
```

| `budget_treasury` revision | Change | Contract |
|---|---|---|
| r0 | Deployed v0.4 | `CBMXLPGY…` |
| r1 | Upgraded in place to v0.5, two admins approved | same ID |
| r2 to r5 | Redeployed | `CAS2IQB6…`, `CAENERKJ…`, `CAH6JXND…`, `CB5BLBA3…` |
| r6 | Redeployed, live now | `CDNRVCAT…` |

Each deploy's raw output is in [`logs/`](logs/) (files named `*-ctg-deploy-*`).

## 5. The four bounty project types, in one service

The bounty lists four example projects. All four run in this service, and all four resolve their contracts from Caatinga's artifacts.

| Bounty example | Here | Evidence |
|---|---|---|
| **Indexer** | Contract events into SQLite with cursor, gap detection and rebuild from empty | [`src/indexer.ts`](src/indexer.ts) · `/events`, `/treasury/lines`, `/treasury/journal` |
| **Relayer** | Outbox with idempotency keys, crash recovery, transient-only retries | [`src/relayer.ts`](src/relayer.ts) · `/proposals`, `/outbox/:key` |
| **Yield keeper** | Invests idle cash in a SEP-56 vault within an on-chain cap, harvests and recommends refunds; people approve | [`src/keeper.ts`](src/keeper.ts) · `/keeper/runs`, `/keeper/funds` |
| **x402 agent API** | Sealed audit report per program, paid per request over x402; also exposed over MCP | [`src/audit.ts`](src/audit.ts) · [`src/mcp.ts`](src/mcp.ts) · `/audit/report` |

**How it meets each bounty requirement**

| Requirement | Where it lives | Evidence |
|---|---|---|
| Deploy at least one contract with Caatinga | `ctg build` and `ctg deploy` | `budget_treasury` and `reserve_vault`, see [`caatinga.config.ts`](caatinga.config.ts) and [deploy logs](logs/) |
| Resolve contract IDs from Caatinga artifacts | `ArtifactResolver` | No contract ID in code or `.env`; six revisions followed live |
| Keep operating through a contract upgrade | `ArtifactResolver`, `Relayer` | Governed v0.4 to v0.5 upgrade and five redeploys with no restart ([section 4](#4-caatinga-hot-swap-through-upgrades-and-redeploys)) |
| Error handling, retries, idempotency | `Relayer`, `retry.ts` | [Section 7](#7-failure-handling-shown-not-claimed) |
| Secure key management | `Signer` | [Section 11](#11-key-management) |
| Runnable service | `pnpm start` | [Section 9](#9-run-it) |
| Deliverables | `submission/`, `FRICTION_LOG.md`, `logs/` | Table at the top |

## 6. AI agents: they propose, people approve

Contract v0.5 adds an **Agent** role. An agent has its own key, may only propose the actions it was granted, within a daily cap the contract enforces, and its signature is refused on `approve`. Granting the role is itself a proposal that a second admin approves.

**Receipts agent** (runs inside Truway's backend). For each expense it:

1. reads the remaining balance of the budget line from the ledger;
2. checks duplicate receipts, the Colombian tax ID (NIT) check digit and the invoice date;
3. asks an LLM (Gemini) whether the purchase fits the line;
4. proposes the expense with its own key only if every hard check passes; otherwise it flags it with reasons for a person.

If the model is unavailable, the invoice is held for a person. There is no all-clear without the review.

**Yield keeper agent.** Keeps committed lines plus a 10% buffer in cash, proposes investing the rest within the vault cap, harvests returns with a full exit (the contract books returns in proportion to the position taken out), books them apart from the budget and recommends refunding them. Only admins can move returns, and never on the word of the person who proposed.

Every agent decision is stored with the SHA-256 of its canonical JSON (its logbook hash), so the auditor can prove a decision was not edited afterwards.

## 7. Failure handling, shown not claimed

| Scenario | Result |
|---|---|
| Same request replayed with the same `Idempotency-Key` | Stored result returned, no second transaction |
| Same key, different body | `422` |
| Approving twice | `409` with the contract error `InvalidState` |
| Indexer started on an empty database | Full state rebuilt in about 20 s, no duplicates |
| Upgrade script crashed mid-run, then rerun | Same proposal reused, no duplicate ([log](logs/20261212-212911-pnpm-s-upgrade-governed.log)) |
| Expense above the line balance | Flagged by the agent, not proposed |
| Milestone paid in advance, over the line | Flagged, not proposed (demo) |
| Wrong NIT check digit, purchase that does not fit the line | The agent flags it with its reasons and proposes nothing |
| The AI model is unavailable (`503`) | The receipts agent holds the invoice for a person |

Every command's raw output is in [`logs/`](logs/) with its exit code and duration.

### Real bugs found while running the demo, and their fixes

Every redeploy restarts proposal ids at 1, and the demo redeployed five times. That exposed bugs that unit tests did not:

| What happened | Cause | Fix |
|---|---|---|
| `/proposals/open` showed proposal 11 of an old contract as open on the new one | The outbox join matched on proposal id only | Scope every lookup by `contract_id` ([`src/api.ts`](src/api.ts)) |
| An approval in Truway did nothing | Its idempotency key was `approve-13`; proposal 13 of an older contract had used it, so the relayer replayed the old result | The key carries the treasury contract id |
| The keeper ignored new returns | Its run key hashed only the fund state, and a second invest, earn, harvest cycle reached exactly the same numbers | The run key also carries the latest indexed event ([`src/keeper.ts`](src/keeper.ts)) |
| A refund proposal failed on the ledger | The keeper and a person created proposals at the same moment; both were simulated with the same next id | A ledger failure without a contract error is simulated again and resent under the same key, up to three times ([`src/relayer.ts`](src/relayer.ts)) |
| The keeper proposed investing before all budget lines existed | Funds arrived before the budget was complete | Humans rejected it; the setup now funds last ([`scripts/demo-setup.sh`](scripts/demo-setup.sh)) |

## 8. The demo

> **Simulated scenario, running live on Stellar testnet.** Andes Labs SAS is a fictional company; every transaction is real on testnet.

**Program:** "Programa de builders Q4 2026", the builders program of a blockchain company, funded with **USD 180,000** from its ecosystem treasury. A self-issued test dollar is used so the program can run at real scale (Circle's testnet faucet gives 20 USDC at a time).

| Budget line | PUC account | USD |
|---|---|---|
| Grants por hitos (milestone grants) | 519595 | 60,000 |
| Auditorías de contratos (contract audits) | 511095 | 30,000 |
| Hackathon y eventos | 519595 | 18,000 |
| Infraestructura y nodos | 513595 | 7,000 |
| Asesoría legal y contable | 511025 | 5,000 |
| Equipo de devrel | 510506 | 5,000 |
| **Total** | | **125,000** |

What the video shows, in the Truway app:

1. **USD 57,360 executed** in 8 expenses, each approved by a second person after the receipts agent cleared it.
2. The agent **stops a USD 36,000 payment** ("milestones 2 and 3 paid in advance"): only USD 33,000 is left on the line. It is flagged for a person, not proposed.
3. The yield keeper proposes investing **USD 42,500** (180,000 minus 125,000 plus the 10% buffer). A second person approves.
4. On testnet the reserve earns one quarter at a 5% reference rate: **USD 529.79**. The keeper harvests it and recommends the refund; an admin proposes it and a second admin approves.
5. An auditor buys the program report for **USD 0.01 over x402**: seal verified, no findings.

The simulator offers one week, one month, one quarter and one year: about USD 41, 175, 530 and 2,125 on USD 42,500.

<p align="center">
  <img src="docs/assets/app-approvals.jpg" alt="Approvals with the receipts agent's review" width="49%">
  <img src="docs/assets/app-reserve.jpg" alt="Reserve and returns" width="49%">
</p>

Reproduce the on-chain part with [`scripts/demo-setup.sh`](scripts/demo-setup.sh) (six budget lines, vault allow-list, agent grant, then funding last).

## 9. Run it

Requirements: Node 22.13+, pnpm, Rust with the `wasm32v1-none` target, Stellar CLI 23+, `ctg` (installed with the dependencies).

```bash
git clone --recurse-submodules https://github.com/truway-xyz/treasury-keeper
cd treasury-keeper
pnpm install

# Two identities in the Stellar CLI keychain: one proposes, the other approves.
stellar keys generate truway-admin --network testnet --fund
stellar keys generate truway-writer --network testnet --fund
# Optional: an agent identity for the keeper and the receipts agent.
stellar keys generate truway-agent --network testnet --fund

cp .env.example .env
export TREASURY_SECOND_ADMIN=$(stellar keys address truway-writer)

pnpm deploy        # ctg build + ctg deploy; writes caatinga.artifacts.json
pnpm start         # http://127.0.0.1:8787
```

The committed `caatinga.artifacts.json` points at the testnet instance used in the demo. `pnpm start` can read it directly; deploy your own to send transactions.

Try the governance loop:

```bash
curl -s localhost:8787/health
curl -s -X POST localhost:8787/proposals \
  -H 'content-type: application/json' -H 'Idempotency-Key: budget-001' \
  -d '{"action":{"type":"SetBudget","project":"Program A","line":"Audits","source":"Ecosystem treasury","chart":"CO_PUC","account":"511095","currency":"USDC","amount":"50000000000"}}'
curl -s -X POST localhost:8787/proposals/1/approve -H 'Idempotency-Key: approve-001'
curl -s localhost:8787/treasury/lines
```

Turn on the yield keeper with `KEEPER_INTERVAL_MS` and `AGENT_IDENTITY`, and the x402 auditor with `AUDIT_PAY_TO` (see [`.env.example`](.env.example)). Try a governed upgrade with `pnpm upgrade:governed`, and the MCP server with `pnpm mcp`.

## 10. API and MCP reference

| Method and path | What it does |
|---|---|
| `GET /health` | Indexer status, resolved contracts, gaps, outbox counts |
| `GET /contracts` | Contracts resolved from Caatinga artifacts (ID, WASM hash, revision) |
| `GET /events` | Indexed contract events |
| `GET /treasury/lines` | Budget, paid and remaining per line |
| `GET /treasury/journal` | Journal entries with chart-of-accounts codes |
| `POST /proposals` | Propose a governance action (idempotent by `Idempotency-Key`) |
| `GET /proposals/open` | Open proposals on the live contract, with the keeper's context |
| `POST /proposals/:id/approve` · `/reject` | Second-person decision (idempotent) |
| `GET /outbox/:key` | Status of a submission by idempotency key |
| `GET /keeper/funds` · `/keeper/runs` | Fund state and the keeper's decisions with logbook hashes |
| `POST /keeper/tick` | Run one keeper pass now |
| `POST /keeper/simulate-yield` | Testnet only: credit returns to the vault |
| `GET /agents/runs` | Receipts agent decisions |
| `GET /audit/projects` | Auditable programs and the report price |
| `GET /audit/report?project=<hex>` | Sealed report, paid per request over x402 |

**MCP tools** (`pnpm mcp`): `treasury_health`, `list_projects`, `keeper_runs`, `quote_audit`, `buy_audit_report`.

## 11. Key management

- Secret keys never touch this repository, `.env` or the database. They live in the Stellar CLI keychain and are read by identity name (`PROPOSER_IDENTITY`, `APPROVER_IDENTITY`, `AGENT_IDENTITY`) at first use, held in memory only.
- Proposer, approver and agent are separate identities. The contract refuses self-approval and refuses an agent's signature on approvals; the service never holds a key that could do both.
- `.env.example` contains public values only. `.env`, `data/` and service output are git-ignored.
- In production the `Signer` interface ([`src/signer.ts`](src/signer.ts)) is backed by a KMS or HSM; nothing else changes. Truway's demo signer service refuses to run on mainnet.

## 12. Caatinga friction log

**10 entries (2 high, 5 medium, 3 low), 82 minutes lost**, each with the raw command output and a suggested fix. The two high ones:

- **F-005:** `ctg upgrade` assumes a single admin calling `upgrade()`. Multisig and DAO contracts cannot use it; the governed upgrade had to be assembled by hand.
- **F-008:** one contract name maps to one instance, with no model for a contract deployed per tenant.

What worked well: artifacts as a release manifest plus a file watcher is a complete release resolver. Full log: [`FRICTION_LOG.md`](FRICTION_LOG.md).

## 13. Live on testnet

| What | Link |
|---|---|
| Treasury of the demo program (`budget_treasury` v0.5, revision 6) | [`CDNRVCAT…O2BCW`](https://stellar.expert/explorer/testnet/contract/CDNRVCATAM2E343GFUZFGUSRQWDK6V3P3FLWPFXBVBMXBPAN4EYO2BCW) |
| Reserve vault (SEP-56) | [`CBNQGDCD…525YK`](https://stellar.expert/explorer/testnet/contract/CBNQGDCDI2MC2APZLGJBRIT4HIQ5NZKZCNXJ7IBI2RFJL63LFLU525YK) |
| Governed upgrade v0.4 to v0.5, approved by the second admin (first treasury, `CBMXLPGY…`) | [`62d73fcc…`](https://stellar.expert/explorer/testnet/tx/62d73fcc0b3ca0d4aef23129c1a05a7614c5c9f12fee5f0602a8a4fa40f404d2) |
| Receipts agent proposing an expense with its own key | [`e9ad40a7…`](https://stellar.expert/explorer/testnet/tx/e9ad40a7872d0bea711e03bf7dae9b7d631026da7acf9fa1737cc4212aab194a) |

## 14. Tests

```bash
pnpm test        # 27 tests: retry policy, idempotency, event storage, action encoding, agents, yield planning
pnpm typecheck
```

## 15. Path to mainnet

- KMS or HSM behind the `Signer` interface; Truway's demo signers already refuse mainnet.
- Real SEP-56 strategy vaults, allow-listed and capped by governance.
- Treasuries funded in USDC through a licensed on-ramp.
- Upstream the friction fixes to Caatinga: governed upgrades and per-tenant contract instances.

## License

Apache-2.0
