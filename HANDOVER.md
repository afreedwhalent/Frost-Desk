# Frost Desk launch guide

## 1. Keep the existing site for rehearsal

1. Open Render → Frost-Desk Api → Settings. Check branch main, build `npm ci --include=dev && npm run build`, start `npm start`, Health Check Path `/health`. Save and wait for Live. Open https://frost-desk-api.onrender.com/health and check that ok is true.
2. In Environment keep DRY_RUN=true. This simulates outbound messages, so your phone will receive no replies. Test on a local disposable database with [the demo](README.md#verify-locally-for-0). Do not point real customer traffic at rehearsal.
3. Before the free database expires, export anything needed. For client use choose an always-on service and a fresh persistent PostgreSQL database with automated backups. Test restoring to an isolated database. Free web instances sleep and can miss jobs and webhook deadlines.

## 2. Prepare Meta and a separate sending environment

1. In Meta Business Settings verify the business, add billing, register the WhatsApp number, enable two-step verification and assign the WhatsApp account and app to a system user. Generate a system user token for whatsapp_business_messaging. Use whatsapp_business_management separately for account management if needed. Record the **phone number ID**, distinct from the phone number and WABA ID. Check the supported Graph version in the app dashboard.
2. In WhatsApp Manager → Message templates, create [these four en_US templates](README.md#whatsapp-manager-template-submissions) with the listed categories and variable order. Wait for approval. Verify Meta accepts the staff alert use case and UPI text on target phones. Obtain staff consent. Publish an HTTPS privacy notice with purpose, retention period, contact, deletion and opt-out instructions. Agree on delivery boundaries, fees, refunds and the annual discount with the baker.
3. First use a Meta test number with allowed test recipients and a dedicated database. Repeat for production with the real number and another fresh database. In Render create a separate Node web service using the same commands as step 1, or replace the existing service's environment together in one deployment after rehearsal. Do not switch modes on the same database. Startup applies migrations and refuses a mode mismatch.
4. Set NODE_ENV=production, DATABASE_URL to the complete private PostgreSQL URI, META_APP_SECRET from App Settings → Basic, WA_TOKEN to the messaging token and WA_API_VERSION to the supported pinned version (default v27.0). Use provider-required TLS and a trusted CA, never disable certificate checks. Set ADMIN_API_KEY, CRON_SECRET and WA_VERIFY_TOKEN to independent random strings from a password manager (32 random bytes each). All three and META_APP_SECRET must differ and have at least 16 characters. Keep secrets in Render and a password manager. Rotate exposed values. Render supplies PORT. Optional PRICES_INR accepts JSON as below.
5. For **real sends only**, set DRY_RUN=false and initially CRON_ENABLED=false before first startup on that fresh database. Check /health. Register the bakery before connecting inbound traffic.

## 3. Register one bakery and issue personal keys

Use PowerShell 7 in a private terminal. Replace the URL if using a separate service. Check the domain before entering the global admin key. Replace the example data with verified values. Numbers use international digits without +. The alert destination is an individual WhatsApp account. Sunday is 0, Saturday is 6. The daily limit counts unpaid orders too.

```powershell
$site = 'https://frost-desk-api.onrender.com'
$auth = @{Authentication='Bearer'; Token=(Read-Host 'Admin key' -AsSecureString); MaximumRedirection=0}
$bakery = @{
  name='Example Bakery'
  phone_number_id='123456789'
  baker_group_number='919000000001'
  support_number='919000000002'
  upi_id='replace@bank'
  google_review_url='https://example.org/review'
  private_feedback_url='https://example.org/feedback'
  privacy_url='https://example.org/privacy'
  prices=@{Vanilla=700;Chocolate=900}
  lead_days=1
  daily_limit=12
  closed_days=@(0)
} | ConvertTo-Json
$shop=Invoke-RestMethod @auth -Method Post -Uri "$site/admin/bakeries" -ContentType application/json -Body $bakery
$shop.id
```

Register once. For an existing bakery use GET /admin/bakeries and select its ID. Run the next block once per person, changing label and role. Save the returned key privately immediately. It cannot be retrieved again. Share via a password manager, never share the admin credential. Clear the terminal and close the session afterward.

```powershell
$person=@{bakery_id=$shop.id;label='Shop owner';role='owner'} | ConvertTo-Json
Invoke-RestMethod @auth -Method Post -Uri "$site/admin/operators" -ContentType application/json -Body $person
```

Open the site root and enter the personal key. Owners confirm payments and cancel orders. Both owner and staff can mark confirmed orders delivered. Sign out on shared devices. To revoke access list GET /admin/operators?bakery_id=UUID and send DELETE /admin/operators/OPERATOR_ID?bakery_id=UUID with admin authorization. Owners can GET /shop/activity and PUT /shop/policy with prices, lead_days, daily_limit, closed_days, support_number and privacy_url using their own bearer key.

## 4. Connect the webhook and test

1. In Meta App Dashboard → WhatsApp → Configuration set the callback to https://frost-desk-api.onrender.com/webhook (replace the host for a separate service). Enter the same WA_VERIFY_TOKEN and click Verify and save. Subscribe to **messages** for inbound messages and delivery statuses. Confirm the app is subscribed to the correct WABA and set Live mode when ready for public traffic.
2. From an allowed personal phone send one message at a time, waiting for each reply. Use a future open date with sufficient lead time.
   `Hi` → `Birthday` → `Vanilla` → `1` → `Yes` → `2030-05-20 morning` → `Happy Birthday` → `PICKUP` → `Confirm + updates`. Use plain Confirm to avoid new marketing consent. Test HELP for a direct baker contact and DELIVERY followed by an address on another order.
3. Check both phones and refresh the dashboard. With the sample prices expect ₹700 total and ₹350 advance. Verify the payee and amount. UPI links do not verify funds. For real orders check the bank statement independently, then enter the exact credit and unique transaction reference. Never rely on screenshots. Tell the customer manually after confirmation. Handle refunds separately. Mark delivered only after handover.
4. Set CRON_ENABLED=true on an always-on service. Reviews run every 15 minutes starting three hours after delivery. Annual reminders run at 10 AM India time 14 days before the occasion. Both require opt-in. Alternatively leave the flag false and schedule authenticated POST /cron/review every 15 minutes and POST /cron/celebration daily at 04:30 UTC using Authorization Bearer CRON_SECRET. Do not run both schedulers. Reply RATE 3 to check feedback, then STOP. Use the local demo to fast-forward dates.
5. Before handover enable MFA, restrict admin access at the network edge, set alerts on /health and authenticated GET /admin/monitor, inspect /admin/issues?bakery_id=UUID daily and follow [recovery instructions](README.md#operator-recovery). Agree who handles unpaid reservations, failed messages, data export and deletion. Enforce retention on orders, addresses, queue payloads, logs and backups. No automatic purge is scheduled. Check token expiry and Meta delivery receipts regularly.

## Personal WhatsApp demo

Use the Meta test sender only (Phone Number ID `1455684507636478`). This optional mode uses a separate `frost_demo` schema on the same PostgreSQL instance. The database login must be able to create schemas. The normal dashboard and jobs stay offline while this service runs the demo. There is no automated template scheduling or UPI payment in this mode.

1. Set DEMO_MODE=true, DRY_RUN=false, CRON_ENABLED=false and DEMO_ACCESS_KEY to a unique random 64-character lowercase hex secret. Keep WA_TOKEN and META_APP_SECRET configured for the test account. Leave DEMO_PHONE absent to lock replies. Never run old builds that lack demo safeguards with these settings.
2. In Render Environment set DEMO_PHONE to the verified WhatsApp recipient that received Hello World. Include country code, digits only. Save and deploy. Check /health for demo configured. This only confirms configuration. Meta still needs to accept the token and deliver the replies. The demo requires phone-based sender identification.
3. Message the Meta test number from that phone. Send Hi → Birthday → Chocolate → 1 → Yes → 2030-05-20 morning → Happy Birthday → PICKUP → Confirm + updates. Choose a future open date. The expected quote is ₹900 with a simulated ₹450 advance. The tester gets both the customer and baker messages.
4. Copy DEMO_ACCESS_KEY from Render into the dashboard sign-in form. Refresh, simulate payment, then mark delivered. Send REVIEW, RATE 5, REMIND and STOP individually in WhatsApp. These are on-demand previews within the service window. They do not test template approvals, automated scheduling or offer redemption.
5. Remove DEMO_PHONE and redeploy to lock replies. To return to rehearsal, remove DEMO_MODE, DEMO_PHONE and DEMO_ACCESS_KEY and set DRY_RUN=true in the same save. Keep the original DATABASE_URL. Demo records remain in the separate schema. Use fictional data and do not share access with clients.
