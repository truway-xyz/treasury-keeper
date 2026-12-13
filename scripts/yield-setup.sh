#!/usr/bin/env bash
# One-time governance setup for the yield keeper, against a running service (pnpm start).
#   1. Admin proposes AllowVault(reserve_vault, 80%), a second person approves.
#   2. Admin re-grants the agent: expenses and investments, 10 proposals a day.
#   3. A funder puts 15 USDC into a small fund, and the admin budgets 5 USDC of it.
# Both contract IDs come from caatinga.artifacts.json. Keys stay in the Stellar CLI keychain.
# Usage: scripts/yield-setup.sh [run-id]
set -euo pipefail
API=${API:-http://127.0.0.1:8787}
RUN=${1:-$(date +%s)}
NET=${CAATINGA_NETWORK:-testnet}
FUNDER=${FUNDER_IDENTITY:-truway-admin}
AGENT=$(stellar keys address "${AGENT_IDENTITY:-truway-agent}")
read -r TREASURY VAULT < <(python3 -c "import json; c=json.load(open('caatinga.artifacts.json'))['networks']['$NET']['contracts']; print(c['budget_treasury']['contractId'], c['reserve_vault']['contractId'])")
hex() { printf '%s' "$1" | shasum -a 256 | cut -d' ' -f1; }
PROJECT="School meals 2026"; SOURCE="Municipal reserve fund"; LINE="Food suppliers"
echo "treasury $TREASURY"; echo "vault    $VAULT (from artifacts)"; echo "agent    $AGENT"

govern() { # label, action-json
  local id
  id=$(curl -s -X POST "$API/proposals" -H 'content-type: application/json' -H "Idempotency-Key: yield-$RUN-$1" -d "{\"action\":$2}" \
    | python3 -c 'import json,sys; d=json.load(sys.stdin); print(json.loads(d["result"]) if d.get("result") else d)')
  echo "▸ $1: proposal $id"
  curl -s -X POST "$API/proposals/$id/approve" -H "Idempotency-Key: yield-$RUN-$1-ok" \
    | python3 -c 'import json,sys; d=json.load(sys.stdin); print("  approved:", d.get("status"), d.get("tx_hash") or d.get("error"))'
}

govern allow-vault "{\"type\":\"AllowVault\",\"vault\":\"$VAULT\",\"maxBps\":8000}"
govern grant-agent "{\"type\":\"SetAgent\",\"agent\":\"$AGENT\",\"allowed\":[\"expense\",\"invest\"],\"dailyCap\":10}"

echo "▸ fund: 15 USDC from the funder"
stellar contract invoke --id "$TREASURY" --source "$FUNDER" --network "$NET" -- fund \
  --from "$(stellar keys address "$FUNDER")" --project "$(hex "$PROJECT")" --source "$(hex "$SOURCE")" --amount 150000000

govern budget "{\"type\":\"SetBudget\",\"project\":\"$PROJECT\",\"line\":\"$LINE\",\"source\":\"$SOURCE\",\"chart\":\"CO_PUC\",\"account\":\"510527\",\"currency\":\"USDC\",\"amount\":\"50000000\"}"
echo "done: the keeper should propose investing what is above 5 USDC + 10% buffer"
