#!/usr/bin/env bash
# Seeds the demo program on the treasury that caatinga.artifacts.json names:
# Legacy Ledger 2026, an event funded by BAF (USD 1,151.92 = 951.92 for the
# event's eight budget lines + 200 for a donation to Fecolsure that waits for
# the final report). The idle part is what the yield keeper may put to work.
#   1. AllowVault(reserve_vault, 80%) and the agent's grant (expenses, investments).
#   2. BAF funds the program; the admin sets the eight budget lines.
# Amounts in base units of the treasury token (7 decimals). Keys stay in the Stellar CLI keychain.
# Usage: scripts/legacy-ledger-setup.sh [run-id]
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
PROJECT="Legacy Ledger 2026"; SOURCE="BAF"
echo "treasury $TREASURY"; echo "vault    $VAULT (from artifacts)"; echo "agent    $AGENT"

govern() { # label, action-json
  local id
  id=$(curl -s -X POST "$API/proposals" -H 'content-type: application/json' -H "Idempotency-Key: ll-$RUN-$1" -d "{\"action\":$2}" \
    | python3 -c 'import json,sys; d=json.load(sys.stdin); print(json.loads(d["result"]) if d.get("result") else d)')
  echo "▸ $1: proposal $id"
  curl -s -X POST "$API/proposals/$id/approve" -H "Idempotency-Key: ll-$RUN-$1-ok" \
    | python3 -c 'import json,sys; d=json.load(sys.stdin); print("  approved:", d.get("status"), d.get("tx_hash") or d.get("error"))'
}

govern allow-vault "{\"type\":\"AllowVault\",\"vault\":\"$VAULT\",\"maxBps\":8000}"
govern grant-agent "{\"type\":\"SetAgent\",\"agent\":\"$AGENT\",\"allowed\":[\"expense\",\"invest\"],\"dailyCap\":10}"

echo "▸ fund: BAF disburses 1,151.92 $SYM"
stellar contract invoke --id "$TREASURY" --source "$FUNDER" --network "$NET" -- fund \
  --from "$(stellar keys address "$FUNDER")" --project "$(hex "$PROJECT")" --source "$(hex "$SOURCE")" --amount "$(units 1151.92)"

# line | Colombian chart of accounts (PUC) | USD
while IFS='|' read -r line account usd; do
  govern "budget-$(hex "$line" | cut -c1-8)" "{\"type\":\"SetBudget\",\"project\":\"$PROJECT\",\"line\":\"$line\",\"source\":\"$SOURCE\",\"chart\":\"CO_PUC\",\"account\":\"$account\",\"currency\":\"$SYM\",\"amount\":\"$(units "$usd")\"}"
done <<'LINES'
Asado y bebidas|519520|333
Salón y aseo|512010|180
Brindis|519520|36.67
Año viejo|519595|15
Imprevistos|519595|37.25
Premios|519595|150
Fotografía y contenido|511095|100
Organización y logística|511095|100
LINES
echo "done: 951.92 budgeted + 10% buffer stays in cash; the keeper may propose investing the rest"
