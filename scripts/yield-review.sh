#!/usr/bin/env bash
# A person reviews the keeper's open investment proposals: rejects one, approves another.
# Usage: scripts/yield-review.sh <reject-id> <approve-id>
set -euo pipefail
API=${API:-http://127.0.0.1:8787}
show='import json,sys; d=json.load(sys.stdin); print(" ", d.get("status"), d.get("tx_hash") or "", d.get("error") or "")'
echo "▸ reject proposal $1 (planned before the budget line was indexed)"
curl -s -X POST "$API/proposals/$1/reject" -H "Idempotency-Key: review-reject-$1" | python3 -c "$show"
echo "▸ approve proposal $2 (invest what is above committed lines + buffer)"
curl -s -X POST "$API/proposals/$2/approve" -H "Idempotency-Key: review-approve-$2" | python3 -c "$show"
