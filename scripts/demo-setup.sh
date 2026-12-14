#!/usr/bin/env bash
# Seeds the demo program on the treasury that caatinga.artifacts.json names:
# "Programa de builders Q4 2026", the builders program of a blockchain company
# (Andes Labs, demo), funded with USD 180,000 by its ecosystem treasury. Six
# budget lines total USD 125,000; with a 10% buffer the rest is idle money the
# yield keeper may put to work.
#   1. The admins set the six budget lines (Colombian chart of accounts, PUC).
#   2. AllowVault(reserve_vault, 80%) and the agent's grant (expenses, investments).
#   3. The fund disburses last, so the keeper never sees money before the
#      budget is complete (it once proposed an investment too early).
# Amounts in base units of the treasury token (7 decimals). Keys stay in the Stellar CLI keychain.
# Usage: scripts/demo-setup.sh [run-id]
set -euo pipefail
API=${API:-http://127.0.0.1:8787}
RUN=${1:-$(date +%s)}
NET=${CAATINGA_NETWORK:-testnet}
FUNDER=${FUNDER_IDENTITY:-truway-admin}
SYM=${TREASURY_TOKEN_SYMBOL:-USD}
AGENT=$(stellar keys address "${AGENT_IDENTITY:-truway-agent}")
read -r TREASURY VAULT < <(python3 -c "import json; c=json.load(open('caatinga.artifacts.json'))['networks']['$NET']['contracts']; print(c['budget_treasury']['contractId'], c['reserve_vault']['contractId'])")
hex() { printf '%s' "$1" | shasum -a 256 | cut -d' ' -f1; }
units() { python3 -c "print(round($1*10**7))"; }
PROJECT="Programa de builders Q4 2026"; SOURCE="Tesorería del ecosistema"
echo "treasury $TREASURY"; echo "vault    $VAULT (from artifacts)"; echo "agent    $AGENT"

govern() { # label, action-json
  local id
  id=$(curl -s -X POST "$API/proposals" -H 'content-type: application/json' -H "Idempotency-Key: demo-$RUN-$1" -d "{\"action\":$2}" \
    | python3 -c 'import json,sys; d=json.load(sys.stdin); print(json.loads(d["result"]) if d.get("result") else d)')
  echo "▸ $1: proposal $id"
  curl -s -X POST "$API/proposals/$id/approve" -H "Idempotency-Key: demo-$RUN-$1-ok" \
    | python3 -c 'import json,sys; d=json.load(sys.stdin); print("  approved:", d.get("status"), d.get("tx_hash") or d.get("error"))'
}

# line | Colombian chart of accounts (PUC) | USD
while IFS='|' read -r line account usd; do
  govern "budget-$(hex "$line" | cut -c1-8)" "{\"type\":\"SetBudget\",\"project\":\"$PROJECT\",\"line\":\"$line\",\"source\":\"$SOURCE\",\"chart\":\"CO_PUC\",\"account\":\"$account\",\"currency\":\"$SYM\",\"amount\":\"$(units "$usd")\"}"
done <<'LINES'
Grants por hitos|519595|60000
Auditorías de contratos|511095|30000
Hackathon y eventos|519595|18000
Infraestructura y nodos|513595|7000
Asesoría legal y contable|511025|5000
Equipo de devrel|510506|5000
LINES

govern allow-vault "{\"type\":\"AllowVault\",\"vault\":\"$VAULT\",\"maxBps\":8000}"
govern grant-agent "{\"type\":\"SetAgent\",\"agent\":\"$AGENT\",\"allowed\":[\"expense\",\"invest\"],\"dailyCap\":10}"


echo "▸ fund: the ecosystem treasury disburses 180,000 $SYM"
stellar contract invoke --id "$TREASURY" --source "$FUNDER" --network "$NET" -- fund \
  --from "$(stellar keys address "$FUNDER")" --project "$(hex "$PROJECT")" --source "$(hex "$SOURCE")" --amount "$(units 180000)"
echo "done: 125,000 budgeted + 10% buffer stays in cash; the keeper may propose investing the rest (42,500)"
