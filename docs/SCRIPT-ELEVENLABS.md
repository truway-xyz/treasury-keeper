# Voiceover for ElevenLabs, scene by scene

Model: Eleven v3 (or Multilingual v2). Voice: calm, clear, professional English narrator.
Paste each block as its own generation so each scene can be cut to its footage.
Audio tags in brackets work with v3; remove them for v2.

## Scene 1 · Problem (0:00–0:20) · on screen: slide 2
[calm] Public money is executed by operators, not by the State. Receipts are reviewed by hand, weeks later, while funds sit idle. A backend for this has to send every payment exactly once, never lose a ledger event, survive contract upgrades... and use AI that cannot move money on its own.

## Scene 2 · Caatinga (0:20–0:40) · on screen: terminal `pnpm deploy`, then `ctg status`
We build and deploy the budget treasury contract with Caatinga. Its artifacts file becomes our release manifest: whatever code the reference treasury runs is the version every organization should run.

## Scene 3 · Governed upgrade (0:40–1:00) · on screen: terminal `pnpm upgrade:governed`, then the service log
Truway sees a newer version. One admin proposes the upgrade. A second admin approves it. The contract moves from version 0.4 to 0.5 on testnet while the service keeps running. The indexer catches the upgrade, reloads its clients, and confirms the artifact is in sync.

## Scene 4 · Agent role (1:00–1:15) · on screen: `agents-demo.ts` output, "Receipts agent ... active"
Then an admin grants the receipts agent the Agent role. The contract lets it propose expenses only. Twenty-five a day, at most. And it refuses the agent's signature on any approval.

## Scene 5 · Agent at work (1:15–1:35) · on screen: agent logbook JSON, then stellar.expert transaction
A team lead registers thirty thousand pesos of bus passes. The agent reads the remaining budget straight from the ledger, checks duplicates, the tax ID, the dates... and asks Gemini whether the purchase fits the line. It does. So the agent proposes the expense on chain, with its own key and a hashed logbook. [short pause] A person still approves.

## Scene 6 · Failures (1:35–1:50) · on screen: slide 5
An expense above the on-chain balance is flagged, not proposed. A replayed request returns the stored result. A crashed upgrade script reuses the same proposal. Nothing is sent twice.

## Scene 7 · Friction and roadmap (1:50–2:10) · on screen: slides 6 and 7
We logged ten Caatinga friction points. Two are high: ctg upgrade assumes a single admin, and there is no model for one contract per tenant. Next: a treasury agent on SEP-56 vaults, an auditor over MCP and x402, and the open package.
[warm] Treasury Keeper. AI proposes. Humans dispose.
