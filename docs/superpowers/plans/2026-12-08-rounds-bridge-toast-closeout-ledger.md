# SDD ledger — plan: C:/Users/Dean/Documents/ChatGPT/Rounds/docs/superpowers/plans/2026-12-08-rounds-bridge-toast-closeout.md
Setup: Ruling: working in place on master's working tree, no worktree, no commits — repo has zero commits and user has not asked to commit (plan Global Constraints); task-start/task-done scripts need commits, so ledger lines are written by hand with "working tree" instead of commit ranges — cost if wrong: no per-task diff ranges for review; review package built from file list instead.
Pre-flight T1→T3: adapter ops (fetchMenu, listChecks, readConfig, listOtherPaymentTypes) vs contractOperations (no config ops). Ruling: defineAdapter validates capabilities only, not operation names; config reads are extra Toast ops — cost: none.
Pre-flight T3→T6: CanonicalCheck {subtotal,tax,total,roundsPayments,lines} matches verifier rules — ok.
Pre-flight T4/T6→T7: sale lines need group/menu. Ruling: group=catalog category, menu=catalog menu_group (Toast menu name; prototype items use 'Rounds') — cost: sheet ordering only.
Pre-flight T3→T8: SIMULATED_ROUNDS_PAYMENT_GUID used as default roundsPaymentGuid — ok.
Task 1: Ruling: BridgeError lives in src/bridge/errors.mjs, re-exported from contracts.mjs — avoids a capabilities↔contracts import cycle — cost: none.
Task 1: complete (working tree, tests: node --test test/bridge-contracts.test.mjs → pass 3 fail 0)
Task 2: complete (working tree, tests: node --test test/business-date.test.mjs → pass 2 fail 0)
Task 3: Ruling: Toast shapes corrected from published OpenAPI YAML (orders/menus/restaurants/config specs) — restaurant config is GET /restaurants/v1/restaurants/{guid} → general.timeZone, general.closeoutHour (scope restaurants:read); Rounds payment type list is GET /config/v2/alternatePaymentTypes (config:read, Toast-Next-Page-Token paging); payments have no `voided` field, so a payment counts as voided when paymentStatus is VOIDED or voidInfo is present; selection `price` is the line total (quantity applied); menu item tax rates are `taxInfo` GUIDs; modifier groups are referenced by integer referenceId in a top-level map — cost if wrong: mapping fixes once a real venue read happens (all marked mock_verified).
Task 3: Ruling: ordersBulk end-of-pages signal is undocumented (guide 403). Client stops at the first empty page, never at a short page, because Toast may cap pageSize — cost: one extra request per date.
Task 3: Ruling: items priced SIZE_PRICE / OPEN_PRICE (price null) are blocked with reason `variable_price`, in addition to the plan's `time_based_price` — the sheet needs one fixed price per item — cost: those items can't be offered until supported.
Task 3: Ruling: modifier "required" read as requiredMode === 'REQUIRED' or minSelections > 0 (fields unverified in docs) — cost: a required group could be missed if Toast names it differently; import still flags priced modifiers.
Task 3: Ruling: centsAtRate moved to src/money.mjs now (plan said Task 6) because the Toast simulator needs it — cost: none.
Task 3: Ruling: simulated 'duplicate' entry voids earlier entries like every other mistake, then stores two copies (plan said it ignores replace) — makes each simulated entry independent of history so 'Entered twice' always means two live copies of this sheet — cost: none (simulator only).
Task 3: complete (working tree, tests: npm test → ℹ pass 47, ℹ fail 0)
Task 4: Ruling: existing assertion in test/domain.test.mjs ("decline and pause…") rejected `updateConfig({ taxBps: 0 })` as an unknown field. The approved spec makes the venue tax rate a manager setting, so that assertion contradicted the spec; replaced with rejections for `merchantFee`/`customerFee` (still fixed) and `taxBps: -1` (out of range). Requirement change, not a pass-the-test edit — reported to user — cost if wrong: a 0% tax venue is allowed.
Task 4: Ruling: once a venue has Toast items, prototype items cannot be re-enabled (422 item_blocked) — their sales would have no Toast item to ring in — cost: none.
Task 4: Ruling: removed Toast items are deleted from catalog_items on publish (order lines keep their own snapshots) — cost: a re-added item comes back disabled.
Task 4: Ruling: a new import supersedes an older pending one (state rejected) — cost: none.
Task 4: Ruling: Toast errors surface as DomainError 502 `toast_<classification>` — cost: none.
Task 4: complete (working tree, tests: npm test → pass 57 fail 0; npm run test:browser → 7 passed)
Task 5: Ruling: added RoundsService.refundsFor(actor, orderId) → [{ key, amount, state, businessDate, createdAt }] (manager only) so refund business dates are observable; also used by the close-out UI — cost: none.
Task 5: Ruling: orders also store `pos_route` at claim (immutable once set, same trigger as business_date) — the close-out must know which route each sale followed even after the venue changes route — cost: none.
Task 5: Ruling: route change is blocked by ANY open order (closed_at IS NULL) or any order dated today, not only claimed ones — an authorized-but-unclaimed prototype order claimed after a switch would land on a Toast sheet with no Toast item — cost: manager must clear open rounds first.
Task 5: Ruling: toast_closeout venues refuse checkout of items without a Toast external id (422 item_unavailable) — cost: none.
Task 5: Ruling: closeout_overdue reconciliation warning is implemented in Task 7 alongside membership, where its test lives — cost: none.
Task 5: complete (working tree, tests: npm test → pass 62 fail 0; npm run test:browser → 7 passed)
Task 6: Ruling: plan property "no order appears in both lines and refunds" is wrong for partial refunds (a partially refunded sale is in the lines and its refund is listed). Replaced with: a same-night fully refunded sale is excluded (listed in sheet.excludedOrders) and its refund is not listed — matches spec §6 — cost: none.
Task 6: Ruling: sheet adds `excludedOrders`, `orders`, `refundsTotal`, `taxBps`; carriedForward entries carry `kind: 'sale'|'refund'` and include refunds dated before the sheet — cost: none.
Task 6: Ruling: a check whose Rounds payments are all voided counts as voided — cost: none.
Task 6: complete (working tree, tests: node --test test/closeout.test.mjs → pass 7 fail 0, fast-check 300 runs)
Task 7: FOUND BY PROPERTY TEST: a same-night fully refunded sale was excluded from its sheet but its refund reappeared on the next night's sheet. Fixed: sheet.excludedRefunds; markCloseoutEntered makes them refund members. Regression: closeout.test.mjs asserts excludedRefunds; property test green.
Task 7: Ruling: markCloseoutEntered refuses (409 closeout_stale) a sheet whose sales/refunds were already entered on another sheet, instead of letting the PK conflict throw — reachable when two overlapping nights are issued and entered out of order — cost: none.
Task 7: Ruling: waived close-outs set member orders' pos.state to `closeout_waived` (spec named only pending/verified) — honest label — cost: none.
Task 7: Ruling: added getCloseout(actor,id); issueCloseout refuses dates after today's business date (422 future_business_date); verifyCloseoutNow on verified/waived returns unchanged, on issued/draft gives 409 closeout_not_entered; verification needs roundsPaymentGuid (409 payment_type_missing) — cost: none.
Task 7: Ruling: the export lives on dashboard().closeoutExport (refundsNotInToast, toastGrossExceedsNetBy) rather than inside #accounting — cost: none.
Task 7: Ruling: closeoutDraft for another venue returns an empty sheet (venue-scoped query) rather than 404 — no data leaks — cost: none.
Task 7: complete (working tree, tests: npm test → pass 80 fail 0, incl. 25-run service property test; npm run test:browser → 7 passed)
Task 8: Ruling: GET /api/closeouts returns { businessDate (venue's current), closeouts } instead of a bare list, so the UI knows tonight's date — cost: none.
Task 8: Ruling: added GET /api/menu/source and POST /api/menu/prep (menuSource / setItemPrepSeconds need routes for the UI) — cost: none.
Task 8: Ruling: roundsPaymentGuid is not force-defaulted at startup; the first menu import sets it from Toast's "Rounds" payment type (simulator provides one) — avoids writing config without a manager actor — cost: verify needs an import first (409 payment_type_missing explains).
Task 8: Note: toastSettings() was written before its test (TDD slip); the test was added right after and exercises every branch.
Task 8: complete (working tree, tests: npm test → pass 82 fail 0; npm run test:browser → 7 passed)
Task 9: Ruling: each finding shows a plain-language label per code (e.g. quantity_mismatch → "Wrong quantity") ahead of the verifier's message — the plan's "plain-language text per finding code"; the verifier message alone never says "quantity" — cost: none.
Task 9: Ruling: "Mark entered in Toast" opens a confirm dialog whose submit is "Mark entered" (it freezes the night); "Save settings" sends only changed fields, and an empty payment-type box never clears a stored ID — cost: clearing the ID needs a new import.
Task 9: Ruling: menu-source and close-out data are fetched live per tab (loadExtras) and not cached offline; close-out needs a connection — cost: none.
Task 9: complete (working tree, tests: npx playwright test test/browser/closeout.spec.mjs RED→GREEN; npm run test:browser → 8 passed; npm test → pass 82 fail 0)
Task 10: Ruling: import-menu and verify REQUIRE --dry-run (usage error 2 without it) — the CLI has no write commands, so a flagless form would be a trap — cost: none.
Task 10: Ruling: added RoundsService.previewMenuImport, previewVerification and diagnostics (read-only); importMenu/#verify now share #readToastMenu/#importDiff/#compareWithToast — keeps the CLI free of SQL — cost: none.
Task 10: Ruling: verify --dry-run uses the night's latest non-draft close-out sheet, else the live draft; with no stored payment type ID it looks up Toast's single "Rounds" Other payment type — cost: a venue with two "Rounds" types gets payment_type_missing (exit 1).
Task 10: Ruling: added validate-config semantics: exit 1 when ROUNDS_TOAST_LIVE_READ=1 but credentials are missing (names only, never values); warnings otherwise; ROUNDS_VENUE_ID selects the venue (default small-victories) — cost: none.
Task 10: complete (working tree, tests: node --test test/bridge-cli.test.mjs RED 0/7 → GREEN 7/7; npm test → pass 89 fail 0)
Task 11: Ruling: merchant onboarding does not state a Toast Web menu path for "Other payment types" (unverified here); the API-credentials path is the plan's — cost: the manager looks it up in Toast.
Task 11: complete (working tree, tests: npm test → 89 pass 0 fail; npm run test:browser ×3 → 8 passed each)
Final review: fresh reviewer (opus), verdict "With fixes", 0 Critical, 4 Important, 11 Minor.
Final: re-graded by effect — #7 (empty night cannot be issued in the UI), #9 (repeated check across live pages → false "Entered twice"), #12 (POS-hidden item can be enabled → unringable sale) raised Minor → Important: each tells a manager to change correct Toast data or leaves a night that can never verify.
Final: fixed #1 next-date check matching — 'a skipped night closed after the next night carried it forward verifies empty', 'a night rung in on the wrong date does not spoil the next night’s correct check', 'a next-date check counts as a wrong-date entry only when it matches the sheet', 'checks claimed by another close-out are ignored and the best match is compared' RED→GREEN, suite 98/98
Final: fixed #2 refunds labelled "to record in Toast" — browser assertion in closeout.spec RED→GREEN, suite 98/98, browser 9/9
Final: fixed #3 silent background verify failures — 'a background check that cannot reach Toast is recorded and shown, then cleared' RED→GREEN, suite 98/98
Final: fixed #4 CLI wrote/migrated databases — 'commands never change the databases, and a missing data folder is an error' RED→GREEN, suite 98/98
Final: fixed #7 empty night — browser 'an empty night can be closed with nothing to ring in' RED→GREEN, browser 9/9
Final: fixed #9 duplicate checks across pages — 'a check repeated across shifting pages is read once' RED→GREEN, suite 98/98
Final: fixed #12 POS-hidden items — 'mapMenu marks items hidden from the Toast register', 'items hidden from the Toast register are blocked' RED→GREEN, suite 98/98
Final: Ruling: verifyCloseout keeps returning { state, findings }; matched check GUIDs come from a new matchChecks() so existing assertions stand unchanged; a stray unmatched check is a new finding `other_check` — cost: a night whose extra check belongs to an unverified earlier night shows other_check until that night is verified.
Final: Ruling: the read-only CLI may leave SQLite's -wal/-shm side files beside a database the server had closed; the main files are byte-identical (tested) — cost: two small files appear.
Final: Ruling: unexpected (non-domain) errors in background re-verification are recorded as `internal_error` and their error name (never message) goes to stderr, instead of being rethrown into the shared worker tick — rethrowing would stall payment recovery — cost: none.
Final: minor (deferred): #5 subtotal is not compared exactly; a check-level discount under the per-order tolerance passes.
Final: minor (deferred): #6 closeoutHour/timeZone can change mid-night (splits a night across two sheets); menu publish overwrites them with no configuration event.
Final: minor (deferred): #8 waive is allowed on `entered` before any check has run; message says "with open findings".
Final: minor (deferred): #10 Toast re-verification shares the worker tick with payment recovery; retryAfterMs is not honoured.
Final: minor (deferred): #11 sheet lines are sorted alphabetically, not in Toast menu position order.
Final: minor (deferred): #13 publishing can delete a Toast item still referenced by an authorized, unclaimed order.
Final: minor (deferred): #14 the Toast connection is process-wide (one restaurant GUID), not keyed by venue — latent while sessions are fixed to one venue.
Final: minor (deferred): #15 toCents rounds sub-cent values instead of raising a schema error.
Final: Ruling: declined — Toast field names/semantics (selection price, paymentStatus/voidInfo, requiredMode) — stand as mock_verified; a live read is the only check — cost: mapping fixes on first live read.
Final: Ruling: declined — standard tax chosen by plurality of taxInfo GUIDs — stands; a venue whose majority items use an unusual rate would block the wrong items, visible in the import diff before publishing — cost: manager re-imports after fixing Toast.
Final: Ruling: declined — combined-tip fallback (spec §7) not built — stands; spec makes it conditional on open item 1 — cost: tip_mismatch findings if Toast Other payments can't carry tips.
Final: Ruling: declined — fast-check generator depth not audited — stands; both properties found or guard real bugs — cost: unknown edge combinations.
Final: Ruling: declined — pre-existing payment/outbox/session logic — out of scope; covered by its earlier review.
Final: Ruling: declined — styles.css quality — out of scope here; UI walkthrough ranked separately for the user.
Final: Ruling: declined — docs prose beyond spot checks — stands.
Final: Ruling: declined — verify/waive set pos_state without bumping order version or per-order events — stands; close-out-level events record it and pos_state is not an ownership change — cost: an order's history view lacks the close-out step.
Final: Ruling: declined — a 401 on a just-issued token re-logs in once more — harmless, stands.
Final: Ruling: declined — Task 4 taxBps (incl. 0%) — already reported to the user as a requirement change.
