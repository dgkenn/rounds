# Rounds Bridge: Toast Menu Sync and Verified Close-out — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Import a Toast venue's menu through its read-only API. Produce a nightly close-out sheet the manager rings into Toast as one "Rounds" check, then verify that check against the Rounds ledger. Everything works locally through a labelled Toast simulator.

**Architecture:**
- A new `src/bridge/` module holds the adapter contracts, the capability registry, the Toast read client, the Toast simulator, business-date logic, and pure close-out building and verification.
- `RoundsService` (`src/domain.mjs`) keeps owning the database. It gains catalog, config and close-out methods that call the bridge modules.
- The venue's `posRoute` decides whether the per-order simulator outbox runs (`simulator`) or close-out tracking runs (`toast_closeout`).

**Tech stack:** Node 24.18 ES modules, `node:sqlite`, `fetch`, `node:test`, Playwright 1.65.2, plus `fast-check@4` as the one new dev dependency.

**Spec:** `docs/superpowers/specs/2026-12-08-rounds-bridge-toast-closeout-design.md`. Read it first; this plan does not repeat its rationale.

## Global Constraints

- **Money:** integer cents everywhere. Toast returns decimal dollars. Convert with `toCents(value)` (Task 3) only, never with `value * 100` inline.
- **Toast access is read-only.**
  - No request other than GET, except the token login POST.
  - No `guest.pi:read` scope.
  - Tokens are never persisted, logged or sent to the browser.
- **Live Toast reads require** `TOAST_CLIENT_ID`, `TOAST_CLIENT_SECRET` and `TOAST_RESTAURANT_GUID` in `.env`, **and** `ROUNDS_TOAST_LIVE_READ=1`. Otherwise the Toast simulator is used. The UI label reads exactly `Simulated Toast` or `Live Toast read`.
- **Defaults must keep existing tests passing:**
  - `posRoute` `simulator`
  - `taxBps` 625
  - `timeZone` `America/New_York`
  - `closeoutHour` 4
- **Rounding tolerance:** 1¢ per order on the sheet.
- **Finding codes, exactly:** `missing_item`, `quantity_mismatch`, `unexpected_item`, `price_mismatch`, `tip_mismatch`, `amount_mismatch`, `duplicate_check`, `not_found`, `voided_check`, `entered_on_wrong_date`.
- **Close-out states, exactly:** `draft`, `issued`, `entered`, `verified`, `discrepancy`, `waived`.
- **Capability levels, exactly:** `unsupported`, `scaffold`, `mock_verified`, `sandbox_verified`, `device_verified`, `pilot_verified`.
- **Assertions:** never weaken an existing one. Run `npm test` and `npm run test:browser` at the end of every task that touches `src/` or `public/`.
- **Git:** the repository has no commits and the user has not asked for any. **Do not commit**; leave changes in the working tree.

## Review Focus

1. **Paged Toast results.** A busy night has more than one page of `ordersBulk`. Verification must read every page for both dates. A test with simulator page size 2 must find a Rounds check on page 3.
2. **Toast token expiry mid-run.** A 401 on a request made with a cached token must trigger exactly one re-login and retry, then classify as `credentials`. The test counts login calls.
3. **Double "Mark entered" (double-tap or retry).** A second call with the same revision returns the same close-out unchanged. A call with a stale revision gets a 409. Membership is frozen once.
4. **Toast decimal amounts.** Values like `12.3`, `0.1 + 0.2`-style floats and `null` tip amounts must convert exactly: `toCents(12.3) === 1230`, `toCents(0.30000000000000004) === 30`, `toCents(null) === 0`.
5. **A night with zero Rounds sales.** The sheet is empty and issuing records "nothing to enter". Verification finding no Rounds check gives `verified`. Finding one gives `unexpected_item`.

---

### Task 1: Bridge contracts and capability registry

**Files:**
- Create: `src/bridge/contracts.mjs`, `src/bridge/capabilities.mjs`
- Test: `test/bridge-contracts.test.mjs`

**Interfaces:**
- Produces:
  - `capabilityLevels` (frozen array, order as in Global Constraints)
  - `capabilityNames` (frozen array): `merchant_auth, location_discovery, menu_import, item_mapping, price_sync, availability, tax_config, order_create, payment_attach, external_tender, order_update, fulfillment_updates, kitchen_routing, cancellation, refund_sync, historical_sales, order_read, webhooks, settlement, offline, idempotency, lookup_by_reference`
  - `defineAdapter(provider: string, capabilities: Record<name, level>, operations: Record<string, Function>) → frozen adapter`. Throws on an unknown capability name, an unknown level, or a missing capability. Every name in `capabilityNames` must be declared.
  - `requireCapability(adapter, name, minimum = 'mock_verified')`. Throws `BridgeError('unsupported_capability')`.
  - `class BridgeError extends Error { code }`
  - `providerCapabilities` (frozen map): `simulator`, `toast`, `square`, `checkmate`
  - `capabilityMatrix() → [{ provider, capability, level }]`
  - `contractOperations` (frozen): `{ CatalogSource: ['fetchMenu'], PosReader: ['listChecks'], PosRecorder: ['recordOrder', 'updateOrder'], PaymentAdapter: ['authorize', 'capture', 'void', 'refund', 'lookup'] }`. The spec's PosReader `listOrders` is named `listChecks` here because it returns checks.
  - `createSimulatorPaymentAdapter(simulator: ProviderSimulator) → adapter` (in `contracts.mjs`). Each operation delegates to `simulator.execute(key, kind, params)`; `lookup(key)` to `simulator.lookup(key)`. `domain.mjs` keeps calling the simulator directly in this build, so behavior does not change.

- [ ] **Step 1: Write failing tests** `defineAdapter rejects incomplete or unknown capability declarations` and `registry declares Toast read-only`:
  - `defineAdapter('x', {}, {})` throws.
  - A full declaration with `order_create: 'magic'` throws.
  - `providerCapabilities.toast.menu_import === 'mock_verified'`
  - `providerCapabilities.toast.order_read === 'mock_verified'`
  - `providerCapabilities.toast.order_create === 'unsupported'`
  - every `checkmate` capability is `unsupported`
  - `requireCapability(toastAdapter, 'order_create')` throws code `unsupported_capability`
  - `simulator payment adapter delegates`: with a temp `ProviderSimulator`, `adapter.authorize(key, params)` then `adapter.lookup(key)` returns the same record as `simulator.lookup(key)`
- [ ] **Step 2: Run** `node --test test/bridge-contracts.test.mjs`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement both modules.** Declare `square` from the existing scaffold's evidence: `merchant_auth: 'scaffold'`, `location_discovery: 'mock_verified'`, the rest `scaffold` or `unsupported`. Declare `simulator` capabilities `mock_verified` for what `src/simulator.mjs` does (`order_create`, `refund_sync`, `fulfillment_updates`, `idempotency`, `lookup_by_reference`) and `unsupported` otherwise.
- [ ] **Step 4: Run.** Expected: PASS.

### Task 2: Business date

**Files:**
- Create: `src/bridge/business-date.mjs`
- Test: `test/business-date.test.mjs`

**Interfaces:**
- Produces:
  - `businessDate(epochMs: number, { timeZone: string, closeoutHour: number }) → 'YYYY-MM-DD'`. Local wall-clock time in `timeZone`; hours before `closeoutHour` belong to the previous date.
  - `nextDate('YYYY-MM-DD') → 'YYYY-MM-DD'`
  - `toToastDate('YYYY-MM-DD') → 'YYYYMMDD'`
  - `fromToastDate(20261208 | '20261208') → 'YYYY-MM-DD'`

- [ ] **Step 1: Write failing tests** `cutoff and DST boundaries`, with `{ timeZone: 'America/New_York', closeoutHour: 4 }`:
  - `2026-12-09T08:58:00Z` (03:58 EST) → `2026-12-08`
  - `2026-12-09T09:00:00Z` (04:00 EST) → `2026-12-09`
  - `2026-03-08T07:30:00Z` (03:30 EDT, after spring-forward) → `2026-03-07`
  - `2026-11-01T08:30:00Z` (03:30 EST, after fall-back) → `2026-10-31`
  - `2026-11-01T05:30:00Z` (01:30 EDT, first 1:30) → `2026-10-31`
  - `nextDate('2026-12-31') === '2027-01-01'`
  - round-trip of `toToastDate` / `fromToastDate`
- [ ] **Step 2: Run** `node --test test/business-date.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.** Use `Intl.DateTimeFormat(…, { timeZone, hourCycle: 'h23', year, month, day, hour })` parts. If the local hour is before `closeoutHour`, subtract one calendar day using UTC date arithmetic on the parsed local date. Validate `closeoutHour` as an integer from 0 to 23 and the time zone via `Intl`, throwing `RangeError` otherwise.
- [ ] **Step 4: Run.** Expected: PASS.

### Task 3: Toast read client, mapping and simulator

**Files:**
- Create:
  - `src/bridge/toast/client.mjs`
  - `src/bridge/toast/mapping.mjs`
  - `src/bridge/toast/simulator.mjs`
  - `src/bridge/toast/fixtures.mjs`, which builds a Toast-shaped menu from `src/catalog.mjs`
- Test: `test/toast-adapter.test.mjs`

**Interfaces:**
- Consumes: `defineAdapter`, `BridgeError` (Task 1); `toToastDate`, `fromToastDate`, `nextDate` (Task 2).
- Produces:
  - `toCents(value: number | string | null | undefined) → integer`. Decimal-string arithmetic, no float multiply. `null`/`undefined` → 0. A non-finite value throws `BridgeError('schema')`.
  - `class ToastError extends Error { classification: 'credentials'|'rate_limit'|'outcome_unknown'|'rejected'|'schema'; retryAfterMs }`
  - `class ToastClient({ clientId, clientSecret, restaurantGuid, host = 'https://ws-api.toasttab.com', fetchImpl = fetch })` with:
    - `menus() → raw menus V2`
    - `orders({ businessDate }) → raw orders[]`, following every page, `pageSize=100`
    - `restaurantConfig() → { timeZone, closeoutHour } | null`
    - `otherPaymentTypes() → [{ guid, name }] | null` (`null` when the scope is missing, i.e. a 403)
  - `mapMenu(raw) → CanonicalMenuItem[]`. Each item: `{ externalId, name, description, group, menu, price, pricingStrategy, hasPricedModifiers, hasRequiredModifiers, taxRateGuids: string[] (sorted), visible }`.
  - Fixture menu (`fixtures.mjs`): every prototype item without required modifiers, priced as in the prototype, **except** `THE Espresso Marini` at 1700 (so a test can see the Toast price reach customers), one item with `pricingStrategy: 'TIME_SPECIFIC_PRICE'`, one with a different tax-rate set, and the prototype's required-modifier items with a required priced modifier group. All share one standard tax-rate GUID otherwise.
  - `mapChecks(rawOrders, { roundsPaymentGuid }) → CanonicalCheck[]`. Each check: `{ guid, businessDate, voided, lines: [{ externalId, name, quantity, amount }], subtotal, tax, total, roundsPayments: [{ amount, tip, voided }] }`. Only checks with at least one Other payment whose `otherPayment.guid === roundsPaymentGuid` are returned.
  - `createToastAdapter(client) → adapter` built with `defineAdapter('toast', providerCapabilities.toast, { fetchMenu, listChecks({ businessDate, roundsPaymentGuid }), readConfig() → { timeZone, closeoutHour } | null, listOtherPaymentTypes() → [{ guid, name }] | null })`
  - `class ToastSimulator(path)`:
    - `.fetch(url, init)` is Fetch-compatible: login, menus, ordersBulk (honoring `page`/`pageSize`), restaurant config, other payment types
    - `.enterCheck({ businessDate, lines: [{ externalId, name, quantity, unitPrice }], taxBps, tip, roundsPaymentGuid, mistake = 'none', replace = true }) → { guid }`. With `replace`, earlier live Rounds checks for that business date are voided first, as when a manager fixes a check in Toast. `mistake: 'duplicate'` ignores `replace`.
    - `.voidCheck(guid)`
    - `.pageSize` (settable)
    - `.close()`
    - `mistake` is one of `'none'|'wrong_quantity'|'missing_item'|'wrong_tip'|'duplicate'|'next_day'|'voided'`. Simulator amounts are stored and returned as Toast-style decimal dollars.
  - `SIMULATED_ROUNDS_PAYMENT_GUID` (constant exported from the simulator)

- [ ] **Step 1: Verify Toast shapes.** Open Toast's published references and record the exact field names in a comment at the top of `mapping.mjs`:
  - Orders API: `https://doc.toasttab.com/openapi/orders/overview/`
  - Menus V2: `https://doc.toasttab.com/openapi/menus/overview/`
  - Authentication: `https://doc.toasttab.com/doc/devguide/authentication.html`

  Planning assumptions to confirm or correct:
  - login `POST /authentication/v1/authentication/login` with `{ clientId, clientSecret, userAccessType: 'TOAST_MACHINE_CLIENT' }` → `{ token: { accessToken, expiresIn } }`
  - `GET /menus/v2/menus` → `{ menus: [{ name, menuGroups: [{ name, menuItems: [{ guid, name, description, price, pricingStrategy, modifierGroupReferences }], menuGroups }] }], modifierGroupReferences }`
  - `GET /orders/v2/ordersBulk?businessDate=YYYYMMDD&page=N&pageSize=100` → array of orders `{ guid, businessDate, voided, deleted, checks: [{ guid, amount, taxAmount, totalAmount, voided, deleted, selections: [{ item: { guid }, displayName, quantity, price, voided }], payments: [{ type, otherPayment: { guid }, amount, tipAmount, voided?/refundStatus }] }] }`
  - every request sends `Authorization: Bearer …` and `Toast-Restaurant-External-ID`

  The simulator must emit whatever shapes Step 1 confirms.
- [ ] **Step 2: Write failing tests:**
  - `toCents converts Toast decimals exactly`: the Review Focus #4 values, plus `toCents('7.05') === 705` and `toCents(-1.5) === -150`.
  - `client follows every ordersBulk page` (Review Focus #1): simulator `pageSize = 2`, 5 orders, the Rounds check on page 3, `listChecks` returns it.
  - `client re-logs in once on an expired token` (Review Focus #2): simulator expires the token after the first request; the login count is 2 and the request succeeds. On a second 401 it throws classification `credentials`.
  - `client classifies errors`: 429 with `Retry-After: 3` → `rate_limit`, `retryAfterMs === 3000`; 503 → `outcome_unknown`; a network throw → `outcome_unknown`; 400 → `rejected`; a menus body without `menus` → `schema`.
  - `client is read-only`: a fetch spy sees only GET, except the login POST.
  - `mapMenu flags pricing and modifiers`: in the fixture menu, an item with `pricingStrategy: 'TIME_SPECIFIC_PRICE'` gets `pricingStrategy` preserved, and an item with a required priced modifier gets `hasRequiredModifiers === true` and `hasPricedModifiers === true`.
  - `mapChecks keeps only Rounds checks and converts money`: a check paid by card is excluded. A Rounds check with selections `[{ price: 32.0, quantity: 2 }]` maps to `lines[0].amount === 3200`.
- [ ] **Step 3: Run** `node --test test/toast-adapter.test.mjs`. Expected: FAIL.
- [ ] **Step 4: Implement.**
  - The client keeps the token in a private field with its expiry and refreshes 60 s early.
  - Timeouts use `AbortSignal.timeout(12000)` and `redirect: 'error'`.
  - The simulator persists checks in its own SQLite file (never `rounds.sqlite`). It computes check tax as `Math.floor((subtotal * taxBps + 5000) / 10000)` on the whole check, matching `centsAtRate` in `src/domain.mjs`.
- [ ] **Step 5: Run.** Expected: PASS.

### Task 4: Catalog store, venue tax and menu import

**Files:**
- Modify:
  - `src/db.mjs`: tables, migrations, trigger rebuild
  - `src/domain.mjs`: catalog/pricing methods; `checkoutDetails`/`priceCheckout` callers
  - `src/catalog.mjs`: export the prototype list as `prototypeCatalog`; keep `catalog` and `menuItem` exports for compatibility
- Test: `test/catalog-sync.test.mjs`

**Interfaces:**
- Consumes: `createToastAdapter` (Task 3). The `RoundsService` constructor gains `{ toast }`: an adapter, or `null` to disable import.
- Produces:
  - Schema:
    - Table `catalog_items(venue_id, item_id, external_id, source CHECK(source IN ('prototype','toast')), name, description, category, menu_group, price, prep_seconds, prep_source CHECK(prep_source IN ('estimated','observed')), modifiers TEXT json, required_modifier, enabled INTEGER, blocked_reason TEXT, catalog_version INTEGER, PRIMARY KEY(venue_id, item_id))`, seeded from `prototypeCatalog` with `source='prototype'`, `enabled=1`, `prep_source='estimated'` when the venue has no rows.
    - Table `catalog_imports(id TEXT PRIMARY KEY, venue_id, created_at, created_by, state CHECK(state IN ('pending_review','published','rejected')), diff TEXT json, items TEXT json)`.
    - Migration: `order_lines.external_item_id TEXT`. Drop and recreate `immutable_line_snapshot` so it also covers `external_item_id`.
    - Migration: `venue_config` gains `pos_route TEXT DEFAULT 'simulator'`, `tax_bps INTEGER DEFAULT 625`, `time_zone TEXT DEFAULT 'America/New_York'`, `closeout_hour INTEGER DEFAULT 4`, `rounds_payment_guid TEXT`.
  - `config(venueId)` adds `{ posRoute, taxBps, timeZone, closeoutHour, roundsPaymentGuid }` and keeps the existing fields. `pricing.taxBps` is no longer used for checkout; checkout uses `config.taxBps`.
  - `updateConfig` whitelist adds:
    - `taxBps`: integer 0–2500
    - `timeZone`: valid IANA zone
    - `closeoutHour`: integer 0–23
    - `roundsPaymentGuid`: string ≤64 or null
    - `posRoute`: Task 5 owns its validation
  - `catalog(venueId)` returns only `enabled=1` rows, in the existing item shape plus `externalId` and `source`. Availability (86) still applies on top.
  - `async importMenu(actor) → { id, diff: { added: [], removed: [], changed: [{ externalId, field, from, to }], blocked: [{ externalId, reason }] } }`. Manager only. Throws 409 `toast_unavailable` when `toast` is null. `blocked.reason` is one of `time_based_price`, `priced_modifiers`, `required_modifiers`, `tax_rate_differs` (the item's `taxRateGuids` differ from the most common set in the import). The import also calls the adapter's `readConfig()` and `listOtherPaymentTypes()`; non-null results go into `diff.config: { timeZone, closeoutHour, roundsPaymentGuid }`, where `roundsPaymentGuid` is set only when exactly one Other payment type is named `Rounds` (case-insensitive). `null` results leave the manager-entered values in place.
  - `publishMenuImport(actor, importId) → catalog`. Manager only; only from `pending_review`.
    - New Toast items insert with `enabled=0`.
    - Changed items update name/price/description and bump `catalog_version`.
    - Removed items set `enabled=0`.
    - Prototype rows are disabled when the first Toast import publishes.
  - `setItemEnabled(actor, { itemId, enabled }) → catalog`. Manager only. Rejects `enabled: true` with 422 `item_blocked` when `blocked_reason` is set.
  - Publishing applies `diff.config` values to `venue_config`.
  - Toast items get `prep_seconds` from a category default (`{ Cocktails: 180, Boilermakers: 60, Draft: 45, Cans: 20, Wine: 45, Whiskey: 30 }`, else 90) with `prep_source='estimated'`. `setItemPrepSeconds(actor, { itemId, seconds })`: manager only, integer 10–900, keeps `prep_source='estimated'`.
  - `menuSource(actor) → { source: 'prototype'|'toast', lastImportAt, lastPublishedAt, pendingImport: { id, diff } | null, items: [{ itemId, externalId, name, price, enabled, blockedReason, prepSeconds, prepSource }] }`. Manager only.
  - Checkout line snapshots copy `external_id` into `order_lines.external_item_id`.

- [ ] **Step 1: Write failing tests:**
  - `prototype catalog seeds and existing pricing is unchanged`: `catalog(venueId).length` equals the prototype count. Checkout tax on `m0 ×2` is still 200.
  - `venue tax rate drives checkout`: `updateConfig(manager, { taxBps: 700 })`, then checkout `m0 ×2` gives tax 224. `{ taxBps: 2600 }` is rejected with `invalid_configuration`.
  - `import produces a reviewable diff and publishes nothing until approved`: with a simulator-backed adapter, `importMenu` returns `added.length > 0` and `catalog()` is unchanged. After `publishMenuImport` the prototype items are gone and Toast items exist with `enabled=0` (not in `catalog()`).
  - `enabling Toast drinks exposes Toast prices and snapshots the GUID`: enable one item, check out, and the order line has `external_item_id` equal to the Toast GUID. Updating `order_lines.external_item_id` directly in SQL throws `price snapshot is immutable`.
  - `blocked items cannot be enabled`: the time-based-price item, a required-modifier item and the different-tax-rate item each throw `item_blocked`, and `diff.blocked` names their reasons.
  - `prep seconds are estimated and editable`: a published Toast Cans item has `prepSeconds 20`, `prepSource 'estimated'`; `setItemPrepSeconds(…, 5)` → `invalid_configuration`.
  - `price change needs a new publish`: change the simulator price; `catalog()` still shows the old price; the import diff lists `{ field: 'price' }`; after publish `catalog()` shows the new price. An order placed before publish keeps the old `unitPrice`.
  - `non-managers cannot import or publish`: a bartender gets `forbidden`.
  - `migration from the previous schema`: create a DB with the previous `openRoundsDb` shape (build it in the test by dropping the new columns and tables after open), reopen, and the catalog is seeded with defaults.
- [ ] **Step 2: Run** `node --test test/catalog-sync.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.** Make the migrations additive and idempotent, checking `PRAGMA table_info` per column, as in the existing `service_issue` migration. Run the trigger rebuild inside a transaction. `#venueItem` reads from `catalog_items`.
- [ ] **Step 4: Run** the new test, then `npm test`. Expected: all PASS.

### Task 5: POS route, business-date stamping and reconciliation

**Files:**
- Modify: `src/db.mjs`, `src/domain.mjs`
- Test: `test/pos-route.test.mjs`

**Interfaces:**
- Consumes: `businessDate` (Task 2); `config()` fields (Task 4).
- Produces:
  - Migrations: `orders.business_date TEXT` (immutable: add it to `immutable_order_snapshot` via trigger rebuild, allowing the NULL → value transition once) and `payment_operations.business_date TEXT`.
  - `claim()` sets `orders.business_date = businessDate(now, config)` in the same transaction as `capture_requested`. `refund()` sets `payment_operations.business_date` on the new refund operation.
  - `updateConfig` accepts `posRoute ∈ {'simulator','toast_closeout'}`.
    - `'toast_direct'` and `'checkmate'` are rejected with 422 `route_unsupported`.
    - A change records a `venue.pos_route_changed` event with `{ from, to }`.
    - A change is rejected with 409 `route_change_blocked` when any order has `business_date` equal to the venue's current business date, or any open (`closed_at IS NULL`) order is claimed.
  - When `posRoute === 'toast_closeout'`:
    - `#enqueuePos` is skipped.
    - Capture success sets `pos_state = 'closeout_pending'`.
    - A refund leaves `pos_state` unchanged.
    - The order view exposes `businessDate`.
  - `#compareSimulator`: for `toast_closeout` orders, don't require `posSales`. Instead emit `warning` `closeout_overdue` when a captured order's `business_date` is earlier than the current business date minus one day and it is not in an entered/verified/waived close-out. (Membership comes from Task 7. Until then treat every such order as not covered, and add the membership lookup in Task 7.)

- [ ] **Step 1: Write failing tests:**
  - `claim stamps the business date at capture request`: mock time with `t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-09T08:58:00Z') })`. Claim, confirm capture, and `getOrder(...).businessDate === '2026-12-08'`. A SQL update of `business_date` afterwards throws.
  - `toast_closeout skips the per-order outbox`: set the route; checkout, claim, `tick({ force: true })`. The simulator has no `pos_` effects, `pos.state === 'closeout_pending'`, and `reconcile(manager).reconciliation` has no `capture_state_mismatch`.
  - `route changes are refused mid-night`: after a claim today, `updateConfig({ posRoute: 'simulator' })` → `route_change_blocked`; `{ posRoute: 'checkmate' }` → `route_unsupported`.
  - `simulator route is unchanged`: existing behavior. Covered by `npm test` staying green.
- [ ] **Step 2: Run** `node --test test/pos-route.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the new test, then `npm test`. Expected: all PASS.

### Task 6: Close-out sheet builder and verifier (pure)

**Files:**
- Create: `src/bridge/closeout.mjs`
- Test: `test/closeout.test.mjs`
- Run: `npm install --save-dev fast-check@4`

**Interfaces:**
- Consumes: `CanonicalCheck` (Task 3).
- Produces:
  - `buildCloseout({ businessDate, taxBps, sales, refunds, blockers }) → Sheet`.
    - Inputs:
      - `money` is the order's existing money snapshot `{ subtotal, tax, tip, customerFee, … }`.
      - `sales`: `[{ orderId, businessDate, ownerId, lines: [{ externalId, name, unitPrice, group, menu }], money, refundedSameNightFully: boolean }]`
      - `refunds`: `[{ key, orderId, businessDate, amount }]`
      - `blockers`: `[{ orderId, reason }]`
    - `Sheet = { businessDate, lines: [{ externalId, name, group, menu, quantity, unitPrice, amount }], subtotal, expectedTax, collectedTax, roundingDifference, tips, tipsByBartender: { [ownerId]: cents }, excludedCustomerFees, refunds: [...], carriedForward: [{ orderId, businessDate }], orderCount, toleranceCents, blockers, empty: boolean }`
    - Lines group by `externalId` + `unitPrice`, sorted by menu, group, then name.
    - `expectedTax = centsAtRate(subtotal, taxBps)`.
    - `collectedTax` is the sum of `money.tax`.
    - `toleranceCents = orderCount`.
    - Sales with `refundedSameNightFully` are excluded from lines, tips and counts.
    - A sale whose `businessDate` is before the sheet's appears in `carriedForward`.
  - `verifyCloseout(sheet, { checksForDate, checksForNextDate }) → { state: 'verified'|'discrepancy', findings: [{ code, message, externalId?, expected?, actual? }] }`.
    - Rules, applied in this order:
      1. Voided checks are ignored. If there are 0 live checks on the date but ≥1 voided one, report `voided_check` (the entry was voided and not replaced) alongside rule 3's `not_found`.
      2. If there are 0 live checks on the date and ≥1 on the next date → `entered_on_wrong_date`.
      3. If there are 0 checks on both → `not_found`, except an empty sheet → `verified`.
      4. More than 1 live check → `duplicate_check` (still compare the first).
      5. Per externalId: missing → `missing_item`; extra → `unexpected_item`; quantity differs → `quantity_mismatch`; quantity equal but amount differs → `price_mismatch`.
      6. Check `tax` vs `expectedTax` differs by more than `toleranceCents` → `amount_mismatch`.
      7. Sum of Rounds payment amounts ≠ check `total` → `amount_mismatch`.
      8. |payment − (subtotal + collectedTax)| > `toleranceCents` → `amount_mismatch`.
      9. Sum of tips ≠ `sheet.tips` → `tip_mismatch`.
    - `state` is `verified` only when there are no findings.

- [ ] **Step 1: Write failing tests:**
  - `sheet groups lines, computes check-level tax and rounding`: 3 orders of `m0` at 1600, 7%. `subtotal 4800`, `expectedTax 336`, `collectedTax 336` (112 × 3). Then 3 orders priced 1050 at 7%: `expectedTax = 221`, `collectedTax = 3 × 74 = 222`, `roundingDifference = 1`, `toleranceCents = 3`.
  - `fees are excluded and tips split by bartender`: two bartenders. `excludedCustomerFees = 49 × orders`; `tipsByBartender` sums are correct.
  - `same-night full refunds are excluded and other refunds listed`.
  - `carried-forward sales are labelled`.
  - `empty night` (Review Focus #5): `empty === true`. Verify with no checks → `verified`. Verify with one Rounds check → `unexpected_item`.
  - `verifier reports every finding type`: one case each, using `mapChecks` output from simulator checks entered with each `mistake`. `wrong_quantity` → `quantity_mismatch`, `missing_item` → `missing_item`, `wrong_tip` → `tip_mismatch`, `duplicate` → `duplicate_check`, `next_day` → `entered_on_wrong_date`, `voided` → `voided_check` + `not_found`. A correct entry → `verified` with `[]`.
  - `property: sheet totals equal ledger-style totals` (fast-check, `numRuns: 300`, seed printed on failure). For arbitrary arrays of sales (1–20 lines, unit price 100–5000, tip 0–2000, random same-night full refund flags), `subtotal + tips + excludedCustomerFees` equals the sum over non-excluded sales of `money.subtotal + money.tip + money.customerFee`. No order appears in both lines and `refunds`.
- [ ] **Step 2: Run** `node --test test/closeout.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** as pure functions with no I/O. Import `centsAtRate` by moving it to `src/money.mjs` and re-importing it in `domain.mjs`.
- [ ] **Step 4: Run.** Expected: PASS.

### Task 7: Close-out lifecycle in the service

**Files:**
- Modify: `src/db.mjs`, `src/domain.mjs`
- Test: `test/closeout-service.test.mjs`

**Interfaces:**
- Consumes: Tasks 4–6.
- Produces:
  - Tables:
    - `closeouts(id TEXT PRIMARY KEY, venue_id, business_date, revision INTEGER, state, sheet TEXT json, findings TEXT json, created_at, issued_by, entered_at, entered_by, verified_at, waived_by, waive_reason, UNIQUE(venue_id, business_date, revision))`
    - `closeout_members(venue_id, kind CHECK(kind IN ('sale','refund')), ref TEXT, closeout_id, PRIMARY KEY(venue_id, kind, ref))`, with an immutability trigger (no UPDATE or DELETE)
    - Trigger `immutable_closeout_sheet`: `UPDATE` of `sheet`, `business_date`, `revision` or `venue_id` on `closeouts` raises `close-out sheet is immutable`
  - `closeoutDraft(actor, businessDate) → Sheet`. Manager only; `businessDate` must match `/^\d{4}-\d{2}-\d{2}$/`.
    - Sales: captured orders (`payment_state` in captured set) with `business_date <= date`, `pos_route` toast_closeout, and no `closeout_members` row.
    - Refunds: succeeded refund operations with `business_date <= date` and no member row.
    - Blockers: orders with `business_date <= date` whose `payment_state` matches `/requested|unknown/`.
  - `issueCloseout(actor, businessDate) → Closeout`.
    - 409 `closeout_blocked` with the blockers when any exist.
    - Otherwise inserts revision = max + 1, state `issued`. An earlier `issued` revision of the same date becomes `draft` (superseded) in the same transaction.
    - 409 `closeout_frozen` if any revision for the date is `entered` or later.
  - `markCloseoutEntered(actor, id, { revision }) → Closeout`.
    - Idempotent when already `entered` or later with the same revision (Review Focus #3). A stale revision gives 409 `stale_version`.
    - Inserts `closeout_members` for every sale (including excluded same-night full refunds, so they never reappear) and every listed refund, then sets `entered`.
    - The primary key makes double counting impossible; a conflict means an invariant failure and is re-thrown.
  - `async verifyCloseoutNow(actor, id) → Closeout`. Calls `toast.listChecks` for the date and `nextDate(date)`. Stores findings, sets `verified` or `discrepancy`, and on `verified` sets `pos_state = 'closeout_verified'` for member sales. Each run records an event.
  - `waiveCloseout(actor, id, { revision, reason }) → Closeout`. `reason` must be a trimmed string of 10–500 characters. Only from `discrepancy` or `entered`. Records an event.
  - `listCloseouts(actor) → Closeout[]`, newest first.
  - `tick()` also re-verifies `entered`/`discrepancy` close-outs at most every 5 minutes each. The interval is a private constant.
  - The `#compareSimulator` `closeout_overdue` check now uses `closeout_members` joined to close-out state.
  - `#accounting` adds `refundsNotInToast: [{ orderId, amount, at, businessDate }]` and `toastGrossExceedsNetBy` (their sum) for `toast_closeout` venues.

- [ ] **Step 1: Write failing tests:**
  - `issue blocks on uncertain captures`: arm the capture `lose_response` fault, claim; issue → `closeout_blocked` listing the order. After `tick({ force: true })` resolves it, issue succeeds.
  - `full nightly cycle with a corrected mistake`:
    1. Issue, then enter via the simulator with `wrong_quantity`, then `markCloseoutEntered`, then `verifyCloseoutNow` → `discrepancy` with `quantity_mismatch`.
    2. Enter a correct check (`enterCheck` with `replace: true` voids the bad one), verify → `verified`.
    3. `getOrder(...).pos.state === 'closeout_verified'`.
  - `double mark-entered is idempotent and stale revision rejected`.
  - `late refund carries forward and never double counts`: verify date D, then refund one D order on D+1. `closeoutDraft(D+1).refunds` includes it and `carriedForward` is empty. `closeoutDraft(D)` issue → `closeout_frozen`. A direct SQL insert of a duplicate member row throws.
  - `waive requires a manager and a reason`: a bartender gets `forbidden`; reason `'x'` gets `invalid_reason`.
  - `venue isolation`: a manager of `other-venue` cannot read or act on the close-out (404).
  - `issued sheets are immutable`: a SQL `UPDATE closeouts SET sheet = '{}'` throws `close-out sheet is immutable`.
  - `property: random nights never double count` (fast-check, `numRuns: 25`, seed printed on failure): random sequences over 2–3 business dates of checkout+claim, capture fault on/off, `tick`, full or partial refund, issue, enter (correct), mark entered and verify, advancing mocked time across the 04:00 cutoff. Afterwards, issue and enter every remaining date. Assert: no order id appears in two close-outs' members; the summed `subtotal` of all entered sheets equals the summed `money.subtotal` of captured orders minus those fully refunded on their own business date; every refund appears in exactly one entered sheet.
  - `reconciliation flags an overdue close-out`: an order claimed two business dates ago with no close-out → `closeout_overdue` warning. After verify, no warning.
- [ ] **Step 2: Run** `node --test test/closeout-service.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.** All state changes run in `transaction()`. Verification runs the Toast read outside the transaction, then applies results in a transaction guarded by `state IN ('entered','discrepancy') AND revision = ?`.
- [ ] **Step 4: Run** the new test, then `npm test`. Expected: all PASS.

### Task 8: HTTP routes and server wiring

**Files:**
- Modify: `src/server.mjs`
- Test: `test/http.test.mjs` (append)

**Interfaces:**
- Consumes: Tasks 3, 4 and 7.
- Produces:
  - `createApplication` builds the Toast adapter. It uses the live `ToastClient` only when all three `TOAST_*` variables are set and `ROUNDS_TOAST_LIVE_READ === '1'`. Otherwise it uses `ToastSimulator(resolve(dataDir, 'toast-sim.sqlite'))`, sets `roundsPaymentGuid` default to `SIMULATED_ROUNDS_PAYMENT_GUID`, and closes the simulator in `close()`.
  - Routes (manager only unless noted):
    - `GET /api/bridge/status` → `{ toastMode: 'simulated'|'live_read', capabilities: capabilityMatrix() }`
    - `POST /api/menu/import`
    - `POST /api/menu/imports/:id/publish`
    - `POST /api/menu/enabled` `{ itemId, enabled }`
    - `GET /api/closeouts` (list)
    - `GET /api/closeouts/draft/:date`
    - `POST /api/closeouts/:date/issue`
    - `POST /api/closeouts/:id/entered` `{ revision }`
    - `POST /api/closeouts/:id/verify`
    - `POST /api/closeouts/:id/waive` `{ revision, reason }`
    - `POST /api/simulator/toast/enter` `{ closeoutId, mistake }`: allowed only in simulated mode (otherwise 404); manager only; enters the sheet via `ToastSimulator.enterCheck`
  - `:date` matches `\d{4}-\d{2}-\d{2}`; ids match the existing id pattern.
  - `/api/health` adds `toastMode`.

- [ ] **Step 1: Write failing test** `HTTP close-out lifecycle is manager-only and works end to end in simulated mode`:
  - The bartender gets 403 on every new route.
  - The manager: import → publish → enable one item.
  - The customer checks out that item; the bartender claims; the manager sets `posRoute: 'toast_closeout'` beforehand.
  - The manager: draft → issue → simulator enter `none` → entered → verify. Final state `verified`.
  - `/api/bridge/status` reports `toastMode: 'simulated'`.
  - The test env leaves `ROUNDS_TOAST_LIVE_READ` unset.
- [ ] **Step 2: Run** `node --test test/http.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.** Extend the existing route matching. Keep the `orderActions` allowlist pattern: add a `closeoutActions` map `{ entered: 'markCloseoutEntered', verify: 'verifyCloseoutNow', waive: 'waiveCloseout' }`.
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.

### Task 9: Manager UI

**Files:**
- Modify: `public/app.js`, `public/styles.css`, `public/sw.js` (bump cache to `rounds-shell-v3`)
- Test: `test/browser/closeout.spec.mjs`

**Interfaces:**
- Consumes: Task 8 routes.
- Produces (UI contract the browser test relies on):
  - A Manager tab button **Close out**.
  - On that tab:
    - A business-date input labelled **Business date**.
    - A chip with exact text `Simulated Toast` or `Live Toast read`.
    - Buttons **Issue close-out**, **Enter in simulated Toast** (simulated mode only, with a select labelled **Simulated entry**: options `Correct entry`, `Wrong quantity`, `Missing item`, `Wrong tip`, `Entered twice`, `Entered next day`), **Mark entered in Toast**, **Verify now**, **Waive…**.
    - A findings list whose items show plain-language text per finding code.
    - State chip text: `Issued`, `Entered`, `Verified`, `Discrepancy` or `Waived`.
  - Lines are shown as large `×N` quantities grouped by menu group, plus totals, tips by bartender, excluded fees, refunds and carried-forward sections. Blockers are listed above the Issue button, which is disabled while any exist.
  - The Menu availability tab gains a **Menu source** panel:
    - source chip (`Prototype menu` / `Toast menu`) and last import/publish times
    - button **Import from Toast**
    - diff review (added/changed/removed/blocked counts plus a list)
    - button **Publish menu changes**
    - Toast items listed with an enable switch labelled `<name> offered in Rounds`; blocked items show their reason and a disabled switch.
  - Service settings (Overview) gain:
    - a **POS route** select (`Simulator`, `Toast nightly close-out`)
    - **Tax rate (%)**
    - **Rounds payment type ID**

- [ ] **Step 1: Write failing browser test** `manager imports the Toast menu, closes out with a mistake, corrects it and verifies`:
  - Through the UI: import → publish → enable `THE Espresso Marini` → set POS route `Toast nightly close-out`.
  - The customer menu shows `THE Espresso Marini` at `$17.00` (the Toast fixture price, not the prototype's $16.00).
  - Seed one order through `app.service` (checkout + claim) for that item.
  - On the Close out tab: Issue close-out → Simulated entry `Wrong quantity` → Enter in simulated Toast → Mark entered in Toast → Verify now. Expect the `Discrepancy` chip and text matching `/quantity/i`.
  - Then Simulated entry `Correct entry` → Enter in simulated Toast → Verify now. Expect the `Verified` chip.
  - No page errors. Mobile width 390 has no horizontal overflow.
- [ ] **Step 2: Run** `npx playwright test test/browser/closeout.spec.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** in the existing string-render style. Escape every server string with `escape()`. Use `perform()` and `managerAction()` for mutations.
- [ ] **Step 4: Run** `npm run test:browser`. Expected: all PASS.

### Task 10: Bridge CLI

**Files:**
- Create: `src/bridge/cli.mjs`
- Modify: `package.json` (script `"bridge": "node --env-file-if-exists=.env src/bridge/cli.mjs"`)
- Test: `test/bridge-cli.test.mjs`

**Interfaces:**
- Consumes: Tasks 3, 6 and 7, opening `RoundsService` on `ROUNDS_DATA_DIR` or `data/`.
- Produces: commands `health`, `validate-config`, `import-menu --dry-run`, `closeout <date>`, `verify <date> --dry-run`, `export-diagnostics --redacted`. Exit code 0 on success, 1 on failure, 2 on usage error. JSON to stdout.
  - `import-menu --dry-run` prints the diff without creating an import row.
  - `verify --dry-run` prints findings without storing them.
  - `export-diagnostics --redacted` prints config, capability matrix, close-out states and outbox/operation counts. It never prints secrets, tokens, customer names or claim tokens.
  - There are no write commands.

- [ ] **Step 1: Write failing tests.** Spawn `node src/bridge/cli.mjs` with `ROUNDS_DATA_DIR` set to a temp dir and the `TOAST_*` variables unset:
  - `health` exits 0 with `"toastMode":"simulated"`
  - `verify 2026-12-08 --dry-run` exits 0
  - `bogus` exits 2
  - `export-diagnostics --redacted` with `TOAST_CLIENT_SECRET=supersecret` set (still simulated mode) never contains `supersecret` and never contains a seeded customer's name
- [ ] **Step 2: Run** `node --test test/bridge-cli.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.

### Task 11: Documentation and final verification

**Files:**
- Modify:
  - `docs/POS_COMPATIBILITY_MATRIX.md`
  - `docs/POS_ADAPTER_CONTRACT.md`
  - `docs/FAILURE_MODE_ANALYSIS.md`
  - `docs/OPERATIONS_RUNBOOK.md`
  - `docs/MERCHANT_ONBOARDING.md`
  - `docs/PROJECT_STATUS.md`
  - `README.md`
  - `.env.example`

- [ ] **Step 1: Update docs:**
  - **Compatibility matrix:** Toast row becomes "Read-only menu import and order read: mock verified against documented shapes; no live read yet; order write unsupported (partner/custom approval)". Generate its capability table from `capabilityMatrix()` output pasted verbatim.
  - **Adapter contract:** document the four contracts, the levels and `posRoute`.
  - **Failure-mode analysis:** #17 (invalid mapping → blocked items and import diff), #38 (business date and DST tests), and new rows for close-out mistakes, each pointing to its test name.
  - **Runbook:** nightly close-out procedure, step by step, including "ring it before Toast's own close" and "set the sheet price in Toast if it differs".
  - **Merchant onboarding:**
    1. Create Standard API credentials (Toast Web → Integrations → Toast API access → Manage credentials → Standard API; scopes `menus:read`, `orders:read`, and any config scopes available).
    2. Create an Other payment type named "Rounds".
    3. Ask the Toast rep about custom integration access.
  - **`.env.example`:** add `TOAST_CLIENT_ID=`, `TOAST_CLIENT_SECRET=`, `TOAST_RESTAURANT_GUID=`, `ROUNDS_TOAST_LIVE_READ=0`, with a comment that live reads hit production Toast read-only.
  - **Project status:** test counts from the actual run, and the open items from spec §"Open items".
- [ ] **Step 2: Run** `npm test` and `npm run test:browser`, three full browser runs. Expected: all PASS. Record the counts in `PROJECT_STATUS.md`.
- [ ] **Step 3: Request the independent whole-change review** (superpowers:requesting-code-review). Fix confirmed findings with regression tests and record them in `docs/ASTRA_REVIEW.md`.
