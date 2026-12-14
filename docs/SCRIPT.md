# Demo video script (about 2 minutes)

1. **Problem (0:00).** Companies and blockchain programs move budgets through many hands; finance and auditors reconcile invoices by hand at month end, while cash sits idle. A backend for this must send each payment exactly once, never lose a ledger event, survive contract upgrades, and use AI that cannot move money on its own.

2. **Caatinga (0:20).** The budget-treasury contract is built and deployed with ctg. Its artifacts file is the release manifest: whatever code the reference treasury runs is the version every organization should run.

3. **Governed upgrade (0:40).** Truway sees a newer version. One admin proposes the upgrade, a second admin approves it. The contract moves from v0.4 to v0.5 on testnet while the service keeps running; the indexer detects the upgrade, reloads its clients and confirms the artifact is in sync.

4. **Agent role (1:00).** An admin grants the receipts agent the Agent role. The contract lets it propose expenses only, at most 25 a day, and refuses its signature on approvals.

5. **Agent at work (1:15).** A team lead registers 30,000 pesos of bus passes. The agent reads the remaining budget from the ledger, checks duplicates, the tax id check digit and dates, then asks Gemini whether the purchase fits the line. It does, so the agent proposes the expense on chain with its own key and a hashed logbook. A person still approves.

6. **Failures (1:35).** An expense above the on-chain balance is flagged, not proposed. Replayed requests return the stored result. A crashed upgrade script reuses the same proposal.

7. **Friction and roadmap (1:50).** Ten Caatinga friction entries, two high: ctg upgrade assumes a single admin, and there is no model for one contract per tenant. Next: the treasury agent on SEP-56 vaults, the auditor over MCP and x402, and the open package.
