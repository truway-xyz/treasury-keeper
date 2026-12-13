#!/usr/bin/env bash
# People act on the keeper's latest run: an admin proposes the refund it recommended,
# a second person approves it, and approves the keeper's open reinvestment.
set -euo pipefail
API=${API:-http://127.0.0.1:8787}
read -r P S AMT TO OPEN < <(curl -s "$API/keeper/runs" | python3 -c "
import json,sys
r=next(x for x in json.load(sys.stdin) if any(s['kind']=='refund' for s in x['plan']['steps']))
s=next(s for s in r['plan']['steps'] if s['kind']=='refund')
inv=[x for x in r['results'] if x['kind']=='invest' and x.get('status')=='confirmed']
print(r['fund']['project'], r['fund']['source'], s['amount'], s['to'], inv[0]['key'] if inv else '-')")
REF="refund-$(date +%s)"
echo "▸ admin proposes RefundYield $AMT to $TO"
ID=$(curl -s -X POST "$API/proposals" -H 'content-type: application/json' -H "Idempotency-Key: $REF" \
  -d "{\"action\":{\"type\":\"RefundYield\",\"project\":\"$P\",\"source\":\"$S\",\"to\":\"$TO\",\"amount\":\"$AMT\",\"reference\":\"$REF\"}}" | python3 -c 'import json,sys; print(json.loads(json.load(sys.stdin)["result"]))')
echo "  proposal $ID"
show='import json,sys; d=json.load(sys.stdin); print(" ", d.get("status"), d.get("tx_hash") or "", d.get("error") or "")'
echo "▸ second person approves the refund"; curl -s -X POST "$API/proposals/$ID/approve" -H "Idempotency-Key: $REF-ok" | python3 -c "$show"
if [ "$OPEN" != "-" ]; then
  INV=$(sqlite3 "${DB_PATH:-data/keeper.db}" "SELECT json_extract(result,'$') FROM outbox WHERE idempotency_key='$OPEN'")
  echo "▸ second person approves the keeper's reinvestment (proposal $INV)"
  curl -s -X POST "$API/proposals/$INV/approve" -H "Idempotency-Key: approve-$OPEN" | python3 -c "$show"
fi
