#!/usr/bin/env bash
# Testnet only: adds returns to reserve_vault (resolved from Caatinga artifacts), as a real yield source would.
# Usage: scripts/yield-accrue.sh [amount-in-base-units]
set -euo pipefail
NET=${CAATINGA_NETWORK:-testnet}; WHO=${FUNDER_IDENTITY:-truway-admin}
VAULT=$(python3 -c "import json; print(json.load(open('caatinga.artifacts.json'))['networks']['$NET']['contracts']['reserve_vault']['contractId'])")
echo "▸ accrue ${1:-5000000} into $VAULT"
stellar contract invoke --id "$VAULT" --source "$WHO" --network "$NET" -- accrue --from "$(stellar keys address "$WHO")" --assets "${1:-5000000}" 2>&1 | grep -E "Success|Event: Accrued|^\"|error" | cut -c1-220
