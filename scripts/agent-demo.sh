#!/usr/bin/env bash
# Receipts agent demo against a running service (pnpm start).
# Reviews two expenses on the latest budget line booked to $ACCOUNT:
#   1. notebooks charged to a supplies line: the agent proposes it on chain;
#   2. rum charged to the same line, wrong NIT check digit: the agent flags it.
# Then replays the first request to show idempotency, and prints the logbook.
# Usage: scripts/agent-demo.sh [run-id]
set -euo pipefail
API=${API:-http://127.0.0.1:8787}
RUN=${1:-$(date +%s)}
ACCOUNT=${ACCOUNT:-519530}   # PUC 519530: supplies and stationery
read -r P L S < <(curl -s "$API/treasury/lines" | python3 -c "import json,sys; l=[x for x in json.load(sys.stdin) if x.get('account')=='$ACCOUNT'][-1]; print(l['project'], l['line'], l['source'])")
ids="\"project\":\"$P\",\"line\":\"$L\",\"source\":\"$S\""
show='import json,sys; d=json.load(sys.stdin); p=d.get("proposal") or {}; j=d.get("judgement") or {}
print("  decision :", d.get("decision"), "(replayed)" if d.get("replayed") else "")
print("  summary  :", d.get("summary"))
print("  model    :", j.get("verdict"), "|", "; ".join(j.get("reasons", [])))
print("  logbook  :", d.get("logbookHash"))
print("  on chain :", p.get("status"), p.get("tx_hash") or "", d.get("error") or "")'

review() { # key, body
  curl -s -X POST "$API/agents/receipts/review" -H 'content-type: application/json' -H "Idempotency-Key: $1" -d "$2"
}

echo "▸ 1. Notebooks for scholarship students, 120 USDC"
review "review-$RUN-ok" "{$ids,\"propose\":true,\"expense\":{\"id\":\"$RUN-1\",\"reference\":\"EXP-$RUN-1\",\"amount\":120,\"currency\":\"USDC\",\"concept\":\"Notebooks and lab kits for scholarship students\",\"category\":\"Supplies\",\"beneficiary\":\"Papeleria El Estudiante\",\"taxId\":\"800197268-4\",\"invoiceDate\":\"$(date +%F)\",\"receipt\":\"invoice-$RUN-1\"},\"invoice\":{\"amount\":120}}" | python3 -c "$show"

echo; echo "▸ 2. Rum for the end-of-term party, 90 USDC, wrong NIT check digit"
review "review-$RUN-bad" "{$ids,\"propose\":true,\"expense\":{\"id\":\"$RUN-2\",\"reference\":\"EXP-$RUN-2\",\"amount\":90,\"currency\":\"USDC\",\"concept\":\"Bottles of rum for the end of term party\",\"category\":\"Supplies\",\"beneficiary\":\"Licores La 14\",\"taxId\":\"900123456-1\",\"invoiceDate\":\"$(date +%F)\",\"receipt\":\"invoice-$RUN-2\"},\"invoice\":{\"amount\":90}}" | python3 -c "$show"

echo; echo "▸ 3. Request 1 replayed with the same Idempotency-Key"
review "review-$RUN-ok" '{}' | python3 -c "$show"

echo; echo "▸ 4. Logbook: anyone can recompute sha256(entry)"
curl -s "$API/agents/runs" | python3 -c 'import json,sys; [print("  ", r["decision"].ljust(7), r["logbookHash"][:16], "verified" if r["verified"] else "MISMATCH") for r in json.load(sys.stdin)[:2]]'
