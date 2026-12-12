# Unified Maya workspace

Canonical runtime: `whatsapp-saas/` — this is what Railway deploys. Do not deploy the historical root copy or claude.Maya as separate customer products.

Merged from Claude.Maya: two-pane inbox, conversation-level human takeover, manual reply (24-hour window, accepted Meta response required), per-industry pipeline, actual activity analytics, structured business knowledge, dental and banking presets, and campaign preview. Existing industry presets, multi-agent accounts, data format, AI provider fallback and WhatsApp Cloud API routing retained. No fabricated seed conversations or simulated sales metrics are imported.

Security fixes: tenant-scoped lead actions, token redaction, signed incoming webhooks, duplicate number rejection, isolated simulation, atomic JSON file saves, message-ID deduplication, explicit reply status. New manual credential changes and the legacy Embedded Signup are deliberately disabled until verified current Meta integration is completed; existing credentials remain in the existing store. This is a staging branch, not a completed secure public SaaS. Existing plaintext credentials require encryption and rotation planning; PostgreSQL/Supabase migration, email verification, durable queue/outbox, rate limits, deletion/revocation, approved templates, consent and billing are separate milestones. No live Meta requests in automated tests. Back up /data and confirm DB_PATH before deploying. Confirm configured META_APP_SECRET matches existing webhook before rollout. Campaign preview is local only and never sends. Calling is not ported because the original was a toggle without a calling backend.

Tests: `cd whatsapp-saas && npm ci && npm test`. CI also syntax-checks frontend script. The production deployment is unchanged until reviewed.

## Meta App Review preparation

Use the QODIFY LTD business portfolio. Keep the pilot restricted to approved test tenants, emails and phone numbers. Confirm the original LetsMaya Meta app is accessible and owned by the intended portfolio before configuring credentials or replacing any production settings.

### Draft permission explanations

- `whatsapp_business_management`: A business administrator connects their own WhatsApp Business Account through Meta Embedded Signup from the LetsMaya dashboard. LetsMaya uses this permission to confirm the selected account and business phone number and subscribe the account to the app's webhook so messages can be routed to that business's workspace.
- `whatsapp_business_messaging`: LetsMaya receives incoming messages for a connected number and displays them in the business's inbox. It sends replies on that business's behalf through its configured agent or when an operator takes over and replies from the inbox.

### Review evidence to capture after the live pilot works

1. Record a test administrator opening LetsMaya, selecting an agent, launching Meta Embedded Signup and completing the account and phone selection. Show the connected number and activation state in LetsMaya.
2. From a separate test handset, send an inbound message to the connected number. Show that message in the matching LetsMaya inbox and demonstrate a reply arriving on the handset. Use test data and keep credentials and verification codes out of the recording.
3. Verify the public privacy and data deletion URLs work. Provide Meta a usable reviewer account and exact reproduction steps through its review form.
4. Confirm the business's access verification and both permission decisions separately. Before exposing signup publicly, complete a fresh end-to-end test with an unrelated business account and a user without an app role.

Meta references: [Tech Providers](https://developers.facebook.com/docs/development/release/tech-providers) and [WhatsApp Business Platform](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview/).
