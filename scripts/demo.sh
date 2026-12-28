#!/usr/bin/env bash
set -euo pipefail
# Load only the local demo credentials. Never run with shell tracing.
read -r admin cron port < <(node --input-type=module -e 'import "dotenv/config";console.log(process.env.ADMIN_API_KEY,process.env.CRON_SECRET,process.env.PORT)')
base="http://127.0.0.1:$port"
read -r bakery phone < <(node scripts/demo.mjs seed)
customer() {
  jq -nc --arg phone "$phone" --arg body "$1" --arg id "$(node -p 'crypto.randomUUID()')" --arg ts "$(date +%s)" \
    '{object:"whatsapp_business_account",entry:[{changes:[{field:"messages",value:{metadata:{phone_number_id:$phone},messages:[{from:"910000000001",id:$id,timestamp:$ts,type:"text",text:{body:$body}}]}}]}]}' |
    curl -fsS "$base/admin/simulate-webhook" -H "Authorization: Bearer $admin" -H 'Content-Type: application/json' --data-binary @- >/dev/null
}
for message in Hi Birthday Vanilla 1 Yes '2099-05-20 morning' 'Happy Birthday' PICKUP 'Confirm + updates'; do
  customer "$message"
done
order=$(curl -fsS "$base/admin/orders?bakery_id=$bakery&status=PENDING_ADVANCE" -H "Authorization: Bearer $admin" | jq -er '.[0].id')
reference="DEMO-$order"
for status in CONFIRMED DELIVERED; do
  curl -fsS -X PATCH "$base/admin/orders/$order/status" -H "Authorization: Bearer $admin" -H 'Content-Type: application/json' \
    -d "{\"bakery_id\":\"$bakery\",\"status\":\"$status\",\"payment_reference\":\"$reference\",\"received_inr\":350}" | jq '{id,status,advance_amount_inr}'
done
node scripts/demo.mjs advance "$bakery" "$order"
for job in review celebration; do
  curl -fsS -X POST "$base/cron/$job" -H "Authorization: Bearer $cron" | jq .
done
node scripts/demo.mjs verify "$bakery" "$order"
customer 3
