# Rounds Bridge: Toast menu sync and verified nightly close-out

Status: draft for approval · 2026-12-08

## Intent

The first pilot venue (likely Small Victories) probably runs **Toast**. Toast lets outside apps write orders only after partner or custom-integration approval, which takes months. The owner needs Rounds sales to land in Toast, or at least to reconcile easily at the end of the night, **without waiting for that approval**.

Toast does let any venue on Restaurant Management Suite Essentials or higher create its own **read-only** API credentials in Toast Web: Standard API access, with `menus:read` and `orders:read`. This design is built on that:

1. Rounds imports the venue's real Toast menu, so prices and item identities match Toast exactly.
2. Rounds charges cards through its own merchant-connected payment account. Toast does not allow third-party charging.
3. At close, Rounds produces a close-out sheet. The manager rings it into Toast as one check, paid with an "Other" payment type named **Rounds**.
4. Rounds reads that check back from Toast and **verifies** it against its own ledger, so manual entry errors are caught automatically.

When per-order Toast writes become available (Toast custom integration or ItsaCheckmate), step 3 becomes an automatic per-order adapter. Steps 1, 2 and 4 are unchanged.

## Goals

- Toast's sales, product mix and tip reports include Rounds sales, with about 5 minutes of manager work per night.
- Every close-out is independently verified against Toast data. Mismatches are visible and never silently resolved.
- The Rounds menu comes from Toast. Price changes require manager approval before they reach customers.
- A **Rounds Bridge** module with explicit adapter contracts and a capability registry, so later POS routes plug in without core changes.
- Everything is demonstrable locally with no Toast or Square credentials, through a clearly labelled Toast simulator.

## Non-goals (this build)

- Writing orders to Toast. Requires approval we don't have.
- Checkmate or other middleware adapters. The contract must accommodate them; they are not built.
- Real card processing. The payment provider stays the existing simulator, behind a new payment adapter contract. The Square sandbox payment adapter is the next milestone (see Sequencing).
- Toast modifiers that change price. Food, Toast menus V3, multi-location management groups.
- A "summary" close-out mode (one line per tax rate). Cut; itemized only.
- Entering refunds into Toast (see §6, Refunds).
- Postgres migration. Tracked separately in `OPEN_SOURCE_REUSE_MATRIX.md`.

## Anti-goals (failure even if it "works")

- Manual entry that nobody checks. Every close-out ends **verified**, **discrepancy** (with findings), or **waived** (with a manager's written reason). It never ends at "entered".
- A customer-facing price changing without manager approval.
- Sales counted twice. For a Toast venue, Toast is the system of record for sales; the payment account records payments only, never itemized orders.
- Toast or payment secrets in the database, logs, diagnostics or the browser.
- Any scraping, UI automation, or use of staff Toast logins.

## Approaches considered

| Approach | Trade-off | Decision |
| --- | --- | --- |
| A. Standalone: Square payments, nothing in Toast, accountant reconciles | Fastest. Toast reports miss Rounds sales; manual reconciliation | Rejected by owner: Toast must reflect sales or reconcile easily |
| **B. Toast read API + verified nightly close-out check** | No approval needed; minutes of manual entry nightly; verification makes it safe | **Chosen** |
| C. Per-order Toast writes via custom integration or Checkmate | Fully automatic; blocked by approval, fees and unverified external-tender support | Later. The adapter contract is shaped for it; Small Victories should ask its Toast rep now |

## Constraints

- `AGENTS.md` rules apply. Integer cents. Immutable snapshots. Persisted operation keys. Unknown outcomes stay visible. Tests for financial invariants come before the workflow they protect.
- Node 24 ES modules, `node:sqlite`, no framework, existing test stack. New runtime dependencies need a reason. No Toast SDK exists; use `fetch`.
- Toast access is production-only and read-only. Calling it from a developer machine is opt-in: credentials come from `.env`, it is off by default, and the UI shows a "Live Toast read" label. Toast `orders:read` excludes guest PII. Request no `guest.pi:read`.

## Design

### 1. Bridge module (`src/bridge/`)

- `contracts.mjs` defines four contracts, each a plain object of async functions plus a `capabilities` declaration:
  - **CatalogSource:** `fetchMenu()` → canonical menu.
  - **PosReader:** `listOrders({ businessDate })` → canonical POS checks.
  - **PosRecorder:** per-order record or update; **unimplemented** in this build.
  - **PaymentAdapter:** authorize / capture / void / refund / lookup. The existing simulator gets wrapped to satisfy it.
- `capabilities.mjs` is the registry. Each provider declares each capability independently as `unsupported | scaffold | mock_verified | sandbox_verified | device_verified | pilot_verified`. The manager dashboard and `POS_COMPATIBILITY_MATRIX.md` read from it. Unsupported means disabled, never simulated as success.
- **Venue POS route** (new config field `posRoute`):
  - `simulator`: today's per-order outbox, unchanged.
  - `toast_closeout`: new. The per-order outbox is not used, and `pos.state` tracks the close-out instead.
  - `toast_direct` / `checkmate`: reserved, unsupported.
  - One route per venue, changed only by a manager. The change is recorded as an event and never applied mid-business-date.

### 2. Toast read adapter (`src/bridge/toast/`)

- **Auth:** client-credentials login, token cached in memory until expiry, never persisted or logged. Requests send `Toast-Restaurant-External-ID: <restaurant GUID>`.
- **CatalogSource:** menus V2 → canonical items with `externalId` (Toast item GUID), name, description, price in cents, menu and group names, and the visibility flags Toast provides.
- **PosReader:** `ordersBulk` for a business date (paged), mapped to canonical checks: selections (item GUID, display name, quantity, price), payments (type, `OTHER` payment GUID, amount, tip), voided/deleted flags, and check totals and tax.
- **Config reads:** restaurant config (time zone, closeout hour) and alternate payment types (to select the "Rounds" Other payment GUID). If Standard access lacks a needed scope, the manager enters the value instead. The adapter declares that capability `unsupported`.
- **Errors** are classified like `src/square.mjs`: `credentials`, `rate_limit` (honor `Retry-After`), `outcome_unknown` (network/5xx; safe to retry reads), `rejected`, `schema` (unexpected shape).
- **Field names** must be checked against Toast's published OpenAPI for orders and menus before finishing. Fixtures are built from those documented shapes and marked `mock_verified` until a real venue read succeeds.

### 3. Toast simulator (`src/bridge/toast/simulator.mjs`)

A `fetch` implementation the adapter can be pointed at, used by default when no Toast credentials exist.
- Serves a menu converted from the prototype catalog into Toast's documented shape.
- Stores checks the manager "enters" through a dev-only panel. The panel can introduce a deliberate mistake (wrong quantity, missed item, wrong tip, entered twice) so verification can be demonstrated.
- Every simulated screen and record is labelled **Simulated Toast**.

### 4. Catalog store and menu sync

- **Tables:**
  - `catalog_items`: per venue, current published items. Fields: `item_id`, `external_id`, `source` (`prototype | toast`), name, description, category/group, `price`, `prep_seconds` + `prep_source` (`estimated | observed`), `enabled_for_rounds`, `catalog_version`.
  - `catalog_imports`: each fetch, with the raw-to-canonical diff and its status (`pending_review | published | rejected`).
- **Existing data:** today's prototype catalog seeds the table with `source='prototype'`. Item availability (86) stays as is.
- **Import:** produces a reviewable diff (new, removed, renamed, price changed). Nothing customer-visible changes until the manager publishes it. Toast items start **disabled for Rounds**; the manager enables the drinks to offer. Items with priced or required modifier groups are imported but cannot be enabled (shown as "needs modifier support").
- **Snapshots:** order lines gain an immutable `external_item_id`. Existing orders keep their snapshots; the immutability trigger extends to the new column.
- **Prep seconds:** Toast has none. Default by category, editable, always labelled estimated.

### 5. Business date

- Each order gets an immutable `business_date` (`YYYY-MM-DD`) **when the bartender claims it** (capture requested), not when capture confirms. A drink claimed at 3:58 belongs to that night even if capture confirms at 4:05, and an order whose capture is still unknown already knows which sheet it blocks.
- The date uses the venue time zone and closeout hour: from Toast config when readable, otherwise manager-set. Default 04:00 America/New_York.
- Refunds get their own business date when the refund is requested, by the same rule.
- DST and cutoff edge cases get explicit tests. This closes failure-mode #38 for this scope.

### 6. Close-out sheet

- **Table `closeouts`:** venue, business date, `revision`, state (`draft | issued | entered | verified | discrepancy | waived`), immutable lines and totals once issued, timestamps, actor.
- **Revisions and late changes:**
  - Until the manager marks a sheet *entered*, re-issuing after new activity creates a new revision that supersedes the old one. Prior revisions are kept for audit.
  - Once a sheet is entered, it is frozen. Nothing ever asks the manager to edit a previous night's Toast check.
  - A late change to an entered date, such as a refund or a capture that was uncertain and later confirms, appears on the **current open business date's** sheet, in a "carried forward" section that names the original date.
  - A sale therefore appears in exactly one close-out. A refund appears in exactly one close-out: the one for its own business date.
- **Contents:** built only from ledger-confirmed captures with that business date.
  - **Lines:** Toast item GUID, name, quantity, unit price, grouped in Toast menu/group order so the manager can follow the Toast screen.
  - **Expected subtotal and tax:** tax computed the way Toast would, as one check-level calculation at the venue's rate. Rounds still records what it actually collected per order. The difference is shown as "rounding" with its amount.
  - **Tax rate:** for Toast-route venues, the manager enters the venue's tax rate in Rounds. The default is a single rate for all drinks; Small Victories is expected to use 7%, Massachusetts plus Boston local option. Checkout uses that rate instead of the hard-coded 6.25%. If Toast items with different tax rates are enabled, the import flags them and they cannot be enabled until per-item rates exist. Per-item rates are a later change.
  - **What the manager pays in Toast:** the **balance Toast shows** on the check, so it closes cleanly, plus the sheet's total tip. Verification accepts a payment-amount difference against Rounds' collected total only up to the declared rounding tolerance.
  - **Tips:** total tips collected, plus **per-bartender tips** (from order ownership) for tip-out.
  - **Refunds:**
    - A same-night **full** refund of an order is excluded from that night's lines, so it never enters Toast.
    - All other refunds (partial, or after the sheet was entered) are **not entered into Toast**. They are listed in the sheet's Refunds section and the accounting export, with order, amount and time. Toast's gross sales will exceed net by that amount, and the export says so. Item allocation stays deferred.
  - **Exclusions:** the Rounds customer fee (Rounds revenue, not venue sales), shown as excluded with its total.
  - **Uncertain orders:** orders whose payment is uncertain or pending block issuing. They are listed first and must resolve before the sheet can issue.
- **Manager steps:** **Issue** → ring the check in Toast with Other payment "Rounds" → **Mark entered**, which starts verification.

### 7. Verification

- **Trigger:** runs when the manager marks a close-out entered, on demand, and on the worker every few minutes until terminal.
- **Read:** Toast checks for the business date **and the following Toast business date** that carry an Other payment with the configured Rounds GUID. A check found only on the following date is an `entered_on_wrong_date` discrepancy: Toast's reports will place those sales on the wrong day. The runbook says to ring the check before Toast's own close.
- **Comparisons:**
  - item GUID × quantity, and each line's amount. A Toast price different from the sheet is a `price_mismatch` finding. Prevention: the import shows unpublished Toast price changes. Items whose Toast pricing is time-based (happy hour) cannot be enabled. The runbook tells the manager to set the sheet price in Toast if it differs.
  - subtotal
  - tax, within a declared rounding tolerance: at most 1¢ per order on the sheet, reported as "explained rounding" with the amount
  - payment amount
  - tip amount. If Toast's Other payment turns out not to accept a tip (open item 1), the fallback is: the payment amount includes the tip, verification compares the combined amount, and per-bartender tips come only from the Rounds export.
  - check count. Zero checks means "not entered yet". More than one means "possible duplicate entry".
- **Outcome:** **verified** only when all comparisons match. Otherwise **discrepancy**, with typed findings (`missing_item`, `quantity_mismatch`, `unexpected_item`, `price_mismatch`, `tip_mismatch`, `amount_mismatch`, `duplicate_check`, `not_found`, `voided_check`, `entered_on_wrong_date`).
- **Resolution:** the manager fixes the check in Toast and re-verifies, or **waives** with a written reason. All results are events. Nothing edits the ledger.
- **Reconciliation:** the existing check in `#compareSimulator` expects a `pos_sale` outbox row for every captured order. For `toast_closeout` venues it must instead expect close-out membership, or it will report false `capture_state_mismatch` errors.
- **Order state:** orders in a verified close-out show `pos.state = closeout_verified`; before that, `closeout_pending`. Reconciliation reports any captured order older than its business date + 1 day that is not in a verified or waived close-out.

### 8. Payments boundary

- **For this build:** the simulator is wrapped as a PaymentAdapter. No behavior change.
- **Next milestone design commitment:** for Toast-route venues, the Square adapter makes **payment-only** charges. No Square Orders, so Square never shows itemized sales that duplicate Toast. `reference_id` = Rounds order ID; `app_fee_money` carries Rounds fees. For a Square-POS venue, a separate route creates the Square Order first and pays it, per `OPEN_SOURCE_REUSE_MATRIX.md`.

### 9. Manager UI

New **Close out** tab:
- business-date picker
- sheet laid out in Toast order, with big quantities
- totals, tips by bartender, excluded fees
- Issue / Mark entered / Re-verify / Waive
- findings list in plain language
- "Simulated Toast" or "Live Toast read" label

New **Menu source** panel inside Menu availability:
- source and last import
- **Import from Toast**, then the diff review, then publish
- enable/disable drinks for Rounds

### 10. Bridge CLI (`npm run bridge -- <cmd>`)

Read-only diagnostics:
- `health`: config present, token obtainable, restaurant GUID, scopes
- `validate-config`
- `import-menu --dry-run`
- `closeout <date>`: print the sheet
- `verify <date> --dry-run`
- `export-diagnostics --redacted`

No command writes provider data or edits the ledger.

### 11. Testing (written first for the financial parts)

- **Unit:** Toast mapping from documented-shape fixtures. Close-out math: rounding, refunds, fee exclusion, uncertain-order blocking, business-date cutoffs including DST.
- **Verification:** every finding type, via simulator-injected mistakes.
- **Invariants:**
  - The same order never appears in two close-outs.
  - Issued close-outs are immutable.
  - Waiving needs a reason and a manager.
  - Venue isolation.
- **Property test (fast-check):** random sequences of checkout, capture, refund and close-out never double-count, and sheet totals equal ledger totals minus excluded fees.
- **HTTP and browser:** manager issue → simulated entry with a mistake → discrepancy → corrected entry → verified. Menu import diff → publish → customer sees the new price.

### 12. Docs to update

- `POS_COMPATIBILITY_MATRIX.md`: Toast becomes "read-only menu/orders: mock verified".
- `POS_ADAPTER_CONTRACT.md`
- `FAILURE_MODE_ANALYSIS.md` (#17, #38, new close-out rows)
- `OPERATIONS_RUNBOOK.md` (nightly close-out procedure)
- `MERCHANT_ONBOARDING.md`: create Standard API credentials; create the "Rounds" Other payment type.
- `PROJECT_STATUS.md`

## Sequencing (builder's call within this order)

1. Bridge contracts, capability registry, `posRoute`.
2. Catalog store, then Toast adapter + simulator, then menu import.
3. Business date + close-out sheet.
4. Verification.
5. UI + CLI.
6. Docs.

Next milestones, outside this build:
- Square sandbox payment adapter, with the Web Payments SDK for card entry.
- First live Toast read, using the venue's own credentials.
- Per-order route once Toast or Checkmate access exists.

## Open items to verify with a real Toast account

1. Whether Toast Other payment types accept a tip as we need.
2. Toast's tax rounding on a large check versus the per-order sum.
3. Whether Standard access exposes restaurant config and alternate payment types, or the manager must enter them.
4. Exact menus V2 and orders field names (from the OpenAPI pages).

## Decisions made after the builder review (designer's calls)

1. Late changes to an entered night carry forward to the current night's sheet. Old Toast checks are never edited.
2. Business date is set at claim, not at capture confirmation.
3. A single manager-entered tax rate for Toast-route venues (7% expected for Small Victories). The manager pays Toast's balance, and rounding is shown.
4. Refunds, other than same-night full refunds, are not entered into Toast. They are listed in the close-out and the export.
5. Toast prices must match the sheet. Time-based-priced items cannot be enabled. A mismatch is a finding.
6. Verification also reads the next Toast business date to catch late entry.
7. Summary mode is cut.
8. Fallback if Toast's Other payment can't carry tips: compare the combined amount.

## Left to the builder

- File layout inside `src/bridge/`.
- Fixture content.
- Worker cadence for re-verification.
- UI layout details within the existing visual language.
- Error copy.
- Whether the Toast simulator shares a SQLite file with the provider simulator. It must not share the app database.
