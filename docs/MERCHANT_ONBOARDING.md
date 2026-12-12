# Merchant onboarding and Square prerequisites

**No merchant is onboarded. No Square account was created by this work.** Signup reached an identity/password/terms step that requires the merchant/user; it remains incomplete. Never store a merchant password in project files or ask a merchant to share it.

## Local preparation

Before provider setup, confirm venue legal entity, operating location/time zone/currency, authorized decision maker, current POS model/version, menu/catalog ownership, tax configuration, tender/accounting expectations, tip pooling, refund/cancellation rules, kitchen routing and degraded-mode fallback. Obtain written venue authorization for account/API access and define requested permissions and data use.

## Square sandbox path

Use provider [Sandbox overview](https://developer.squareup.com/docs/devtools/sandbox/overview). Establish a test account with the authorized operator, then create sandbox access/location and set `SQUARE_SANDBOX_ACCESS_TOKEN`, `SQUARE_SANDBOX_LOCATION_ID`, and `SQUARE_SANDBOX_MERCHANT_ID` locally. Do not commit `.env`, tokens or customer payment source. `src/square-check.mjs` requires these three values and performs a read-only `/v2/locations` identity/location probe; it does not charge or verify POS hardware.

Current client source fixes Square API version `2026-11-18` and sandbox host. Recheck official current documentation before use. Payment source must be provider-tokenized test data. Read [Create payment](https://developer.squareup.com/reference/square/payments-api/create-payment), [Complete payment](https://developer.squareup.com/reference/square/payments-api/complete-payment), and [Webhook signature validation](https://developer.squareup.com/docs/webhooks/step3validate). Full lifecycle integration and webhook endpoint are not present.

## Before real merchant connection

Confirm merchant-connected processing/application fee structure, authorized Square OAuth permissions, production location/currency, catalog and order mappings, tender/order behavior, fee/tip/tax treatment, refund/dispute/payout requirements, data retention and provider terms. Test sandbox lifecycle and then hardware visibility under controlled plan. A successful location probe only identifies an active configured location. Obtain independent financial, security and legal review. No live payment, production OAuth, application fee, payout assertion or POS certification is enabled by this milestone.

## Toast read-only close-out path

The full list of what to collect from the pilot bar, and how, is in [PILOT_BAR_CHECKLIST.md](PILOT_BAR_CHECKLIST.md).

Rounds reads the Toast menu and orders; it never writes to Toast. Order write would need Toast partner or custom-integration approval, which this build does not have.

1. **Create Standard API credentials.** In Toast Web: **Integrations → Toast API access → Manage credentials → Standard API**. Request the scopes `menus:read` and `orders:read`, plus `restaurants:read` and `config:read` if offered (without them, the manager enters the time zone, closeout hour and payment type ID in Service settings). The venue owner creates the credentials and puts `TOAST_CLIENT_ID`, `TOAST_CLIENT_SECRET` and `TOAST_RESTAURANT_GUID` in the local `.env` themselves. Never paste them into chat, tickets or project files.
2. **Create an Other payment type named "Rounds"** with **Tips Enabled**: Toast Web → Finance → Related → Settings → Other payment options → + Add, then publish ([Toast support](https://support.toasttab.com/en/article/Setting-Up-Other-Payment-Options)). The close-out check is paid with it, which is how Rounds finds its check in Toast. The menu import picks up its ID when `config:read` is granted.
3. **Ask the Toast rep about custom integration access** for order write, so a later version could ring orders in directly instead of a nightly sheet.

Live reads stay off until `ROUNDS_TOAST_LIVE_READ=1` is also set, and the server won't start them without `ROUNDS_TOAST_VENUE` naming the one bar whose Toast restaurant it is (no other bar can then import that menu or read its checks). They hit **production Toast, read-only**. Run `npm run bridge -- validate-config` first; it names missing variables and never prints their values. Open questions for the first live read are listed in the design spec (tips on Other payments, tax rounding on a large check, which config scopes Standard access grants).
