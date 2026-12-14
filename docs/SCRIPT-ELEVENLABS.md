# Voiceover for ElevenLabs, scene by scene

Model: Eleven v3 (or Multilingual v2). Voice: calm, clear, professional English narrator.
Generate each block on its own so each scene can be cut to its footage.
Audio tags in brackets work with v3; remove them for v2.
Target length: under 3:00. Speaking rate assumed: about 2.4 words per second.

## Part 1 · Slides (0:00 to 1:05)

### Scene 1 · Hook (0:00 to 0:15) · slide 1
[confident] Organizations lose five percent of their revenue to fraud every year, and more than half of it slips through missing or bypassed controls. Audit and accounting software is a twenty-five billion dollar market, and fourteen billion more sit in onchain treasuries that need the same discipline.
Treasury Keeper puts every payment through a budget line, an accounting code, an AI check and two human approvals.

### Scene 2 · Architecture (0:15 to 0:35) · slide 3
One service reads every contract ID from Caatinga's artifacts and runs four jobs. An indexer that never loses a ledger event. A relayer that sends each transaction exactly once. A yield keeper for idle cash. And an x402 API that sells sealed audit reports. AI agents propose. People approve. The contract enforces it.

### Scene 3 · Bounty and Caatinga (0:35 to 0:55) · slides 5 and 7
Every bounty requirement maps to a layer you can inspect. Contracts are built and deployed with ctg, and the artifacts file is the release manifest. The treasury went through six revisions, one upgrade in place and five redeploys, and the service followed every one of them without a restart.

### Scene 4 · Friction (0:55 to 1:05) · slide 8
We logged ten friction points, eighty-two minutes lost, with a fix proposed for each.

## Part 2 · Demo (1:05 to 2:48), against `demo-cut.mp4` (1:43)

### D1 (cut 0:00 to 0:15) · Inicio, program detail
This is a simulated scenario, running live on Stellar testnet. A blockchain company runs a builders program: one hundred eighty thousand dollars, six budget lines, each with its accounting code. Fifty-seven thousand are already executed.

### D2 (cut 0:15 to 0:31) · Approvals, the 36,000 review, then an all-clear
Every invoice passes the receipts agent first. This one pays two grant milestones in advance: thirty-six thousand dollars, against thirty-three thousand left on the line. The agent does not propose it. It flags it for a person. [short pause] This one checks out.

### D3 (cut 0:31 to 0:44) · Reserve, Santiago approves the investment
Idle cash is the agent's other job. It keeps the committed lines plus a ten percent buffer, and proposes investing the rest, forty-two thousand five hundred, in a reserve vault. A second person signs.

### D4 (cut 0:44 to 1:03) · Simulate one quarter, harvest
On testnet we simulate one quarter at a five percent reference rate. The reserve earns five hundred twenty-nine dollars. The agent harvests it, books the returns apart from the budget, and recommends giving them back to whoever funded the program.

### D5 (cut 1:03 to 1:16) · Ana proposes the refund
Ana proposes the refund. The agent can only recommend it: returns move with two admins, and never on the word of the person who proposed.

### D6 (cut 1:16 to 1:32) · Santiago approves, report purchase
Santiago approves. The returns go back exactly once, even if a request is retried or the service restarts. Then an auditor buys the program report, paying one cent over x402.

### D7 (cut 1:32 to 1:43) · Report result
The report is sealed with a hash anyone can verify. No findings: every line, invoice, agent decision and return reconciles.

## Close (2:48 to 2:58) · slide 11
[warm] Testnet today. Audited budgets next. Treasury Keeper.
