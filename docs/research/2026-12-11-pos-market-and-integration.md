# POS market and integration options for Rounds

Written 2026-12-11. Desk research only. No vendor was contacted, nothing was signed up for, and no form was sent.

## How to read this

- **Evidence limit.** This session could not open web pages directly: the fetch tool was blocked by the session's network rules (it failed on paymentsdive.com and restaurantdive.com). Every fact below comes from web search results that summarised the cited page. I did not read the full page myself. Treat each number as "reported by the cited source", and check the page before you rely on it for money or a contract.
- **Unverified** marks a claim that comes only from a forum, a reseller, a review site or a third-party directory, or that sources disagree on.
- All sources were accessed on 2026-12-11. The list is at the end.

## Short answer

1. **There is no public data on POS share in bars or nightclubs.** I found only restaurant-wide estimates, and they disagree because they measure different things (locations, card volume, small restaurants only).
2. **The best single move needs no new vendor account: make Rounds a native Square POS app.** Rounds already connects each bar's Square account by OAuth. If it also asks for the catalog and orders permissions, it can import the menu, taxes and modifiers from Square and attach an itemized Square order to every payment. For a bar that runs Square POS, every round then shows up in its Square dashboard and reports, with no nightly close-out and no extra fee. "Click Connect Square" becomes the whole onboarding.
3. **For Toast bars, the owner should apply to the Toast Integration Partner program now,** because approval is slow and not guaranteed. Toast already lets other bar payment apps (Rooam, sunday) post payments into Toast checks. Until approved, keep the nightly close-out sheet.
4. **Aggregators are not worth it yet.** Most are built for delivery orders. Omnivore (Olo) is the one that fits pay-at-the-bar apps, but it covers older enterprise systems (Aloha, Micros), not Toast. Use it later, only if a target bar runs one of those.

## 1. Market data (US restaurants and bars)

No source gives a split for bars or nightclubs. Every figure below is for restaurants in general.

| Figure | Value | Source and date | Reliability |
|---|---|---|---|
| Share of small-restaurant card processing (restaurants below the top 250 groups) | Clover ~20% (~175,000 locations), Toast ~17% (~145,000), Square ~13% | Baird research note of 2026-01-07, as reported by Payments Dive and Restaurant Dive | Medium-high. An analyst estimate reported by trade press. Not audited. |
| Same study, 4th place | Global Payments ~11% | A secondary summary of the Baird estimate | **Unverified.** |
| Share of US restaurant payment volume ($962B total) | Oracle Micros ~30%, Toast ~16%, NCR ~16%, Clover ~8%, Square ~8% | UBS report citing IbisWorld, via Payments Dive (2024 or 2025; exact date not confirmed) | Medium. Second-hand estimate. Weighted toward large chains. |
| Restaurant locations by POS (of ~730,000) | Micros ~190,000, Clover ~160,000, Toast ~130,000, NCR ~107,000 | Same UBS/IbisWorld article | Medium. Older than the Toast counts below. |
| Toast locations | ~164,000 at end of 2025; ~171,000 on 2026-03-31; ~189,000 on 2026-09-30 (+21% a year) | Toast results releases of 2026-02-12 and 2026-11-03 | High. Company filings. All restaurant types, worldwide. |
| Clover restaurants | "More than 125,000" | Fiserv press release, May 2025 | High for what it says. Company figure. |
| Square food and beverage | "Hundreds of thousands" of sellers; F&B payment volume +16% a year in Q4 2025 | Block/Square press release, 2026-03-23, citing the Q4 2025 shareholder letter | High but vague. No count. |
| Share of all POS installs (every industry) | Square 28.12%, Clover 6.64% | 6sense, quoted on a Toast marketing blog | Low. Counts website technology, not restaurants. Quoted by a competitor. |
| Lightspeed US restaurants | Sold Upserve (~3,200 US locations) to Skyview Equity in April 2026; focus is now hospitality in Europe | Lightspeed press release, April 2026 | High. |
| Shift4 (SkyTab) | "Touches more than one-third of US restaurants" across its POS brands and processing | Shift4 statement, 2022 | Low-medium. Old and self-reported. |
| US establishments, food service and drinking places | 727,722 (private, Q3 2025) | BLS industry page | High. Not bars alone. |
| US bars (NAICS 722410) | 29,911 | BV Resources page dated Feb 2026 | **Unverified.** Year and method unknown. The exact figure is in Census County Business Patterns. |

**What this means for Rounds**

- For **small, independent bars** (Rounds' likely buyers), the three that matter are **Clover, Toast and Square**, roughly level, at 13–20% each. Then a long tail: SpotOn, Shift4 SkyTab, Heartland/Genius, TouchBistro, Revel, Focus, Lightspeed.
- **Big venues and chains** (hotels, stadiums, chain bars) skew to **Oracle Micros/Simphony and NCR Aloha**.
- **Toast is growing fastest** and says it will add bar features in 2026 (Q4 2025 prepared remarks).
- Reviewers often suggest Square for drink-led bars with little food, and Toast for bars with big food menus (NerdWallet; an opinion, not data).

## 2. Types of POS and what each means for integration

| Type | Examples | Integration effect |
|---|---|---|
| **Cloud, all-in-one with its own payments** | Toast, Square, Clover, SpotOn, Shift4 SkyTab, Heartland/Genius | Has a cloud API, but the vendor earns money on payments, so it controls who may write orders and payments. Write access usually means partner approval (Toast, SpotOn) or an app store review (Clover). Square is the exception: open OAuth for anyone. |
| **Cloud, payment-agnostic** | Lightspeed K-Series, Revel, TouchBistro (partly) | Easier to get a third-party payment accepted. Access is still gated by partner programs. |
| **Legacy on-premise** | NCR Aloha (older versions), Oracle Micros 3700, Focus, POSitouch | No cloud API. A small program (an "agent") must run on the bar's back-office PC. This is what Omnivore does. Install visits, PC changes and outages make onboarding slow. |
| **Enterprise cloud** | Oracle Simphony, NCR Aloha Cloud/Voyix | Good APIs (Simphony "post a check" takes a list of tenders), but partner programs and per-site setup by the venue's IT team. |

**SMB versus enterprise.** An SMB bar wants a self-service "Connect" button. An enterprise venue expects a project with its IT team. Rounds' self-service story only works on cloud systems with OAuth: today that means Square, Clover and Lightspeed K, and Toast once a partner.

## 3. Vendor by vendor

"Click to connect" means a manager can link the app without help, through OAuth or a marketplace button.

| Vendor | Public API / partner program | Click to connect | Read menu, modifiers, tax | Post a paid check with an outside tender | Approval, fees, time |
|---|---|---|---|---|---|
| **Square** | Open. Anyone can build. App Marketplace listing is optional. | **Yes**, OAuth. Rounds already has it. | Yes, Catalog API (`ITEMS_READ`). | Yes. Best path: pay through Square with an `order_id`. Then **no** Orders API fee. Orders paid with `EXTERNAL` (another processor) cost **1% per transaction** (Square docs). Paid orders with a fulfillment show in Square POS and Order Manager (docs). | No approval needed to use it. A Marketplace listing reportedly needs 5 active sellers (**unverified**, forum). Square takes 20% of app revenue from sellers it refers, and pays a 10% referral fee on processing (developer agreement). |
| **Toast** | Standard API access is **read-only** (what Rounds uses now). Writing orders needs the **Integration Partner** program or a custom integration through the bar's Toast rep. | **Yes, after partner approval.** The bar adds the partner in Toast Web's integrations page ("Add Now"). | Yes (Menus V2/V3, `/config/v2/taxRates`). | Yes for partners. An order can carry an `OTHER` payment that points at an alternate payment type the bar set up. A payment can also be added to an existing check later. The amount must come from Toast's `/prices` endpoint. The payment type is set up by hand in Toast Web; the API only reads it (inferred: no write endpoint found). | Steps: application, discovery, compliance/security/legal review, signed agreement, sandbox build, 1-hour certification call, alpha (1 venue), beta (3–5 venues), general release. No timeline published. Toast picks partners by customer demand. Bars reportedly pay **$25 per location per month** for Partner Integrations (Toast blog). Support pages say it "varies by partner". A partner says $50 a month for the Restaurant Management Suite (**unverified**). Toast sells its own Mobile Order & Pay with tabs and pre-authorization, which is a direct competitor. |
| **Clover (Fiserv)** | Open developer platform. Apps must pass App Market review. Public apps only; no private apps. | **Yes.** Installing from the App Market grants OAuth. | Yes (inventory, modifiers, tax rates). | Yes. Create the order by REST, then record a payment with a tender ID "for bookkeeping". A custom tender can reportedly be created by API (`POST /v3/merchants/{mId}/tenders`; **unverified**, forum). | Developer account check, functional review on real devices, legal/privacy review, listing review. **Clover takes 30% of app revenue** (developer terms, 2025-02-20). No published timeline. |
| **Lightspeed K-Series** | Developer portal for approved partners only; customers get access through their account manager. Has an "Order and Pay" API. | Yes, OAuth, once approved. | Yes. | Yes, through the Order and Pay API (`orders-api` scope). | Partner review; terms not public. Lightspeed is leaving US restaurants (sold Upserve, April 2026), so low priority. |
| **SpotOn** | **No open API.** Hand-picked partners through an intake form. Public docs cover a read-only data export API. | No. | Read-only export. | Not documented. | One review says 26 days to get a form back (**unverified**, single anecdote). |
| **Shift4 SkyTab** | SkyTab Marketplace; partner integrations via Lighthouse. | Through the marketplace, after partnership. | Not confirmed. | Not confirmed. | Not public. |
| **Heartland / Genius (Global Payments)** | Partner program. Genius pages mention an "open API". | Not confirmed. | Not confirmed. | Not confirmed. | Not public. |
| **TouchBistro** | Partner-only API. No public portal found. | No. | Not confirmed. | Not documented. | Apply by email (**unverified**, directory). |
| **Revel** | Says it has an open API, with vetted certified partners. | Not confirmed. | Likely. | Not confirmed. | Vendor marketing only. |
| **Focus POS** | API for licensed integrators, Basic auth with key and secret (**unverified**, directory). | No. | Not confirmed. | Not confirmed. | Not public. |
| **NCR Voyix Aloha** | Partner program; Aloha order API (OpenAPI spec). Older Aloha needs an on-site agent. | No. | Yes (partners). | Order creation documented. External tender not confirmed. | Gated. Per-location fees of 30–50% of partner revenue (**unverified**, one review site). |
| **Oracle Simphony** | Simphony Partner Integration Program with a free temporary test lab. Gen2 "post a check" takes a tender list; the config API lists tenders. | No. | Yes. | Yes (documented). | Partner validation; enterprise sales cycle. Micros 3700 (older) needs an on-site agent. |

## 4. Aggregators and middleware

| Product | Covers | Fit for "paid check posted from the bar app" | Price (public or reported) | Lock-in risk |
|---|---|---|---|---|
| **Omnivore (Olo)** | NCR Aloha, PAR Brink, Micros 3700, Simphony (cloud and FE), POSitouch, Squirrel, XPIENT, Dinerware. Maitre'D and NCR Cloud Connect read-only. **Not Toast.** | **Good.** Rooam, sunday, Outpay and Kontactless (pay-at-table, bar tabs, outside tenders) go through it. | ~$30–35 per location per month, passed to venues by other apps (**unverified**, partner help pages). | Medium-high. Olo was taken private by Thoma Bravo (closed 2025-09-12). An on-site agent per venue. |
| **Deliverect** | Many POS (exact count not confirmed), delivery-first. Has dine-in orders with table IDs. | Partial. Built for delivery and order-ahead. No pay-at-table guide found. | Per location by order volume, e.g. €69–166 per month (Software Advice) or $79–149 plus $199 setup (a reseller). Minimum 3 locations for list pricing. | Medium. |
| **ItsaCheckmate** | Claims 150+ platforms (one listing) or 23 POS (older wiki). Delivery-first. Developer API with OAuth per location. | Unknown. Its own FAQ asks whether open checks for in-store order and pay exist; no answer found. | Conflicting: $0.12 per transaction capped at $15 (or $0.15) a month per location for developers; $35–115 per location per month for venues (**unverified**). | Medium. |
| **Chowly** | 50+ POS including Toast, Square, SpotOn, Clover, Revel, Lightspeed. Delivery. | Poor. Delivery order injection. | $0.39 per order, $39 a month minimum, $50 setup (**unverified**, third-party form). | Medium. |
| **Otter** | Clover, Lightspeed K, Loyverse and others. Delivery tablet plus POS. | Poor. | Not public. | Medium. |
| **KitchenHub** | Delivery marketplaces and some POS. Gated API. | Poor. | Not public. | Medium. |
| **Unified APIs (Apideck, Unified.to)** | Square, Clover, Toast, Lightspeed, Shopify, PAR Brink, Revel. One API for many. | Weak. They wrap the vendors' own APIs, so **they do not remove Toast's partner approval**. Apideck says some order writes are Square-only. | Not public. | High for little gain. |

**Takeaway.** Delivery aggregators post orders that the restaurant still has to charge or reconcile. They are not designed for "already paid on the guest's phone, record it against our tender". Omnivore is the exception, but it reaches the systems Rounds' first customers are least likely to use.

## 5. Recommendation

### The three options

| | (a) Direct with top vendors | (b) One aggregator | (c) POS-light |
|---|---|---|---|
| What | Square native now; Toast partner; Clover app later | Omnivore (or Deliverect) for everything | Square payments plus a nightly sheet the manager rings in by hand |
| Bars covered | Square bars now (~13% of small restaurants); Toast and Clover later (~17% and ~20%) | Aloha, Micros, Brink. Not Toast or Square. | All, badly |
| Onboarding | Square: one click. Toast: "Add Now" after approval. Clover: install from the App Market. | Agent install on the bar's PC, often a scheduled visit | Manager types in a sheet every night |
| Cost to the bar | Square: none. Toast: Partner Integrations fee (~$25/location/month, reported). Clover: none from Clover. | ~$30–35 per location per month, reported | None, but staff time every night |
| Cost to Rounds | Build time. Clover takes 30% of app revenue. | Per-location fees plus contract | Already built (Toast sheet) |
| Risk | Toast may refuse or be slow; Toast sells a rival product | Middleman owns the link; private-equity owner | Errors, skipped nights, no live POS data |

### Do this, in phases

**Phase 1 (now, no vendor account needed): Square native POS mode.** The highest-leverage move.

- Add `ITEMS_READ`, `ORDERS_READ` and `ORDERS_WRITE` to the Square OAuth scopes. Today Rounds asks only for payments, customers and merchant profile (`src/payments/square-connect.mjs`). Bars already connected would have to re-connect once.
- On connect, read the catalog: items, variations, modifiers and tax rates. Feed it into the existing menu import and review diff, the same flow as the Toast import.
- For each round, create an itemized Square order, then pay it with the Square payment Rounds already takes, using `order_id`. Because the payment goes through Square, there is no 1% Orders API fee. Paid orders with a fulfillment appear in Square POS and Order Manager (docs). Whether they also print in the kitchen or show on Square KDS is **unverified** (forums disagree).
- Result for a Square bar: connect once and the menu, taxes and sales land in Square automatically. No close-out sheet. No tender to create, because the payment is Square's own.
- **Open questions to test in the Square sandbox first:**
  - **Tabs.** Square does not allow `delay_action` with an explicit `order_id`. The payment must equal the order total. Lowering an approved amount does not reduce the card hold (forum). So the tab flow (hold, lowered capture, tip) needs a design check. One option is to create the itemized order only at close, but that is **unverified**.
  - **Fees and refunds.** How `app_fee_money` and partial refunds show on an order-linked payment.
  - **Totals.** Whether Square's per-item tax rounding matches Rounds' totals to the cent. If not, refuse, don't adjust.

**Phase 2 (owner applies now; build when approved): Toast Integration Partner.**

- **Owner action:** apply at pos.toasttab.com/partners/integration-partner-application. Toast weighs customer demand, so list pilot bars that want it. Do **not** send credentials.
- After approval, build `PosRecorder` for Toast: post the round as an order with an `OTHER` payment against the bar's "Rounds" alternate payment type, with prices from `/prices`. That payment type already exists in today's close-out setup.
- Onboarding becomes: "Add Now" in Toast Web, then Rounds checks the "Rounds" payment type exists and posts one test check.
- Until then, keep the nightly sheet and the read-only check (today's build).
- **Risks:** Toast has its own Mobile Order & Pay with tabs, so approval may be slow or refused. The bar pays Toast a monthly fee.

**Phase 3 (on demand): Clover App Market app.** Clover has the most small restaurants. It is open to any developer after review, gives OAuth on install, and can record a payment against a custom tender. It takes 30% of app revenue, and only public apps are allowed.

**Phase 4 (only for a specific big venue): Omnivore** for Aloha, Micros or Simphony. Or go direct through Oracle's partner program, which has a free test lab.

**Keep (c), POS-light, as the fallback for every other POS.** Make the existing close-out sheet POS-neutral (Toast-specific wording only where Toast is the route).

### What Claude can build now without any vendor account

1. **Square catalog import and itemized orders**, against the Square sandbox (already set up) and `test/fake-square.mjs`. Raise capability levels only on evidence.
2. **A general POS adapter interface.** Extend the existing contracts in `src/bridge/` with: `connect`, `importCatalog` (menu, modifiers, taxes), `ensureTender` (create or find the outside tender, where the API allows), `postPaidCheck` with a stable reference, `lookupByReference`, and `testCheck`. The capability names already exist (`external_tender`, `tax_config`, and others).
3. **A POS onboarding wizard.**
   - Step 1: "Which POS do you use?"
   - Square: connect, import the menu, review, done.
   - Toast now: read-only credentials checklist and the nightly sheet. Toast later: "Add Now" and a test check.
   - Clover, Lightspeed, SpotOn, Aloha, Micros, others: "Not connected yet; nightly summary". Also record the bar's POS so demand can be counted for partner applications.
4. **Simulators** for a Toast write (orders with an `OTHER` payment, `/prices`, add payment to a check) and Clover (orders, custom tender, payment record), built from the published API docs, at `mock_verified` only.
5. **A "prove the link" step.** A test check that runs in sandbox or simulation only. In live mode a person runs it; nothing is charged automatically.

### What the owner would sign up for or apply to

| Item | When | Cost (reported) |
|---|---|---|
| Nothing new for Square native mode (the existing Square developer app) | Now | None |
| Toast Integration Partner application | Now (slow) | No developer fee found. Bars pay the Partner Integrations fee. |
| Clover developer account and App Market review | When a Clover bar is lined up | 30% of app revenue |
| Square App Marketplace listing (optional, for discovery) | After 5 active sellers (**unverified**) | 20% of revenue from referred sellers |
| Omnivore partner contract | Only for an Aloha, Micros or Simphony venue | Per location, not public |

## 6. Biggest unknowns

1. **POS share among bars.** No data found. The cheapest fix is to ask every pilot or prospect bar which POS it uses, recorded in the wizard.
2. **Whether Toast will approve Rounds**, and how long it takes. No timeline is published, and Toast sells a rival product.
3. **Square tabs with itemized orders.** Delayed capture, a lowered hold and tip against an attached order need a sandbox test.
4. **Square kitchen printing and KDS** for orders created by an app. Forums disagree.
5. **The real Toast Partner Integrations fee** for bars: $25 or $50 a month, or per partner.
6. **Clover custom tender by API.** Forum evidence only, and partly old.
7. **Aggregator pricing and paid-check support.** Nothing public except reseller figures.

## Sources

All accessed 2026-12-11, through search-result summaries (see "How to read this").

Market data
- Payments Dive, "Toast, Clover battle for small eateries" (Baird, 2026-01-07): https://www.paymentsdive.com/news/toast-clover-battle-for-small-eateries/809108/
- Restaurant Dive, same story: https://www.restaurantdive.com/news/toast-clover-battle-for-small-eateries/809137/
- Payments Dive, UBS/IbisWorld restaurant payment volume: https://www.paymentsdive.com/news/toast-clover-restaurant-customers-competition/746525/
- Toast Q4 and full-year 2025 results (2026-02-12): https://www.businesswire.com/news/home/20260212058106/en/Toast-Announces-Fourth-Quarter-and-Full-Year-2025-Financial-Results
- Toast Q4 2025 prepared remarks: https://s28.q4cdn.com/141746709/files/doc_financials/2025/q4/Q4-25-Prepared-Remarks.pdf
- Toast Q3 2026 results (2026-11-03): https://seekingalpha.com/pr/20711782
- Fiserv/Clover press release (May 2025): https://www.businesswire.com/news/home/20250517084733/en
- Square, "Why leading restaurants are switching to Square" (2026-03-23): https://www.businesswire.com/news/home/20260323084852/en/Why-Leading-Restaurants-are-Switching-to-Square
- Toast blog quoting 6sense: https://pos.toasttab.com/blog/on-the-line/best-square-competitors-and-alternatives
- Lightspeed sells Upserve (April 2026): https://www.lightspeedhq.com/news/lightspeed-commerce-divests-upserve-u-s-hospitality-product-line-to-skyview-equity-transaction-sharpens-focus-on-core-growth-engines-of-retail-in-north-america-and-hospitality-in-europe/
- Shift4 SkyTab launch (2022): https://investors.shift4.com/news-events/press-releases/detail/164/commerce-technology-leader-shift4-launches-skytab-pos-next-gen-restaurant-point-of-sale-system
- BLS food services and drinking places: https://www.bls.gov/iag/tgs/iag722.htm
- BV Resources, bars and nightclubs: https://www.bvresources.com/articles/first-research-us-industry-profile/bars-nightclubs
- Census County Business Patterns 2022: https://www.census.gov/data/datasets/2022/econ/cbp/2022-cbp.html
- NerdWallet, best bar POS: https://www.nerdwallet.com/best/small-business/bar-pos-systems

Square
- Orders API overview (1% fee for non-Square payments): https://developer.squareup.com/docs/orders-api/what-it-does
- External payments: https://developer.squareup.com/docs/payments-api/take-payments/external-payments
- Payments pricing with Square APIs: https://developer.squareup.com/docs/payments-pricing
- Order-ahead use case: https://developer.squareup.com/docs/orders-api/order-ahead-usecase
- Delayed capture: https://developer.squareup.com/docs/payments-api/take-payments/card-payments/delayed-capture
- Update payments: https://developer.squareup.com/docs/payments-api/update-payments
- OAuth permissions: https://developer.squareup.com/docs/oauth-api/square-permissions
- OAuth overview: https://developer.squareup.com/docs/oauth-api/overview
- Developer Integration and Marketing Agreement: https://squareup.com/us/en/legal/global-developer-integration-marketing-agreement
- App partner page: https://squareup.com/us/en/partnerships/app-partner
- Forum, 1% fee billing: https://developer.squareup.com/forums/t/orders-api-1-fee-for-non-square-payment-providers-who-is-billed-what-basis-au-gst-treatment/27143
- Forum, minimum seller count: https://developer.squareup.com/forums/t/app-does-not-meet-the-minimum-seller-count-requirement-to-submit/21729
- Forum, printing and KDS: https://developer.squareup.com/forums/t/orders-api-fulfillment-printing-detecting-merchant-print-settings-and-does-the-order-need-to-be-paid/28028
- Forum, open orders alpha: https://developer.squareup.com/forums/t/joining-the-open-orders-alpha-unpaid-api-orders-as-open-tickets-on-square-register/28086
- Forum, delay_action with order ID: https://developer.squareup.com/forums/t/delay-action-complete-with-order-id/15864
- Forum, lowering an approved amount: https://developer.squareup.com/forums/t/delayed-capture-authorization-adjustment-to-card-network-for-amount-reductions-on-delayed/26261

Toast
- Integration partnership process: https://doc.toasttab.com/doc/devguide/integrationDevProcess.html
- Partner integration overview: https://doc.toasttab.com/doc/devguide/apiPartnerIntegrationOverview.html
- Integration partner application: https://pos.toasttab.com/partners/integration-partner-application
- Becoming a partner, customer API credentials: https://support.toasttab.com/en/article/Customer-Requesting-API-Credentials
- Alternative payment types on orders: https://doc.toasttab.com/doc/devguide/apiCreatingAnOrderWithPaymentInformation.html
- Adding payments to a check: https://doc.toasttab.com/doc/devguide/apiAddingPaymentsToACheck.html
- Configuration API, alternate payment types (GET): https://doc.toasttab.com/openapi/configuration/operation/alternatePaymentTypesGet/
- Toast POS integrations blog ($25 per location): https://pos.toasttab.com/blog/on-the-line/toast-pos-integrations
- Add or remove a partner integration: https://support.toasttab.com/en/article/Adding-or-Removing-an-Integration-with-Toast-Partner-Connect
- sunday on Toast: https://support.toasttab.com/en/article/Sunday-Partner-Integration
- Rooam on Toast: https://pos.toasttab.com/integrations/rooam/
- Toast Mobile Order & Pay tabs: https://support.toasttab.com/en/article/Setting-Up-Tabs-Pre-Authorization-for-Toast-Mobile-Order-Pay
- Toast Mobile Payments FAQ: https://support.toasttab.com/en/article/Toast-Mobile-Payments-Digital-Menus-FAQ
- Earlier Rounds research on the read-only Toast API: `docs/TOAST_API_RESEARCH.md`

Clover
- Developer terms (30%, 2025-02-20): https://www.clover.com/developer-agreement
- Submit app for approval: https://docs.clover.com/dev/docs/gdp-submit-your-app-for-approval
- Functional review playbook: https://docs.clover.com/dev/docs/clover-functional-review-playbook
- Create a payment record on an order: https://docs.clover.com/reference/ordercreatepaymentfororder
- Community, create tender by REST: https://community.clover.com/questions/2032/create-tender-using-rest-api.html
- Community, private apps: https://community.clover.com/answers/18407/view.html

Other vendors
- Lightspeed K-Series OAuth (via Nango): https://nango.dev/docs/api-integrations/lightspeed-k-series
- Lightspeed Order and Pay API: https://apis.io/apis/lightspeed-pos/lightspeed-pos-order-and-pay-api/
- SpotOn integrations: https://spoton.com/integrations
- SpotOn developer docs: https://developers.spoton.com/restaurant/docs
- SpotOn Capterra reviews: https://www.capterra.com/p/197473/SpotOn-Restaurant/reviews/
- Oracle Simphony Gen2, post a check: https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/op-api-v1-checks-post.html
- Oracle Simphony partner program: https://www.oracle.com/food-beverage/restaurant-pos-systems/pos-integrations/next-gen-api-for-restaurant-pos/
- NCR Voyix partner programs: https://www.ncr.com/about/become-a-partner
- Aloha order API: https://apis.io/apis/aloha-pos/aloha-pos-order-api/
- Aloha API review: https://supergood.ai/api-report-card/aloha-ncr
- Shift4 marketplace: https://shift4.com/marketplace
- Revel open API: https://revelsystems.com/why-revel/open-api-integrations/
- Global Payments Genius integrations: https://www.globalpayments.com/point-of-sale/integrations
- TouchBistro (directory): https://apis.io/providers/touchbistro/
- Focus POS (directory): https://www.techbloat.com/software/focus-pos/

Aggregators
- Omnivore API (Olo): https://www.olo.com/omnivoreapi
- Olo partner: Outpay: https://partners.olo.com/partners/outpay/
- Olo partner: sunday: https://partners.olo.com/partners/sunday/
- Thoma Bravo completes Olo acquisition: https://www.thomabravo.com/press-releases/thoma-bravo-completes-acquisition-of-olo
- Omnivore fee via 7shifts: https://kb.7shifts.com/hc/en-us/articles/4417513876243
- Omnivore fee via WISK: https://help.wisk.ai/en/articles/4423343-pos-integration-omnivore
- Deliverect pricing: https://www.deliverect.com/pricing
- Deliverect eat-in orders: https://developers.deliverect.com/v1.1-restaurants/docs/how-to-handle-eat-in-orders
- Deliverect via Software Advice: https://www.softwareadvice.com/retail/deliverect-profile
- Thrive POS reseller page for Deliverect: https://www.thrivepos.com/en-us/thrive-pizza-point-of-sale-with-deliverect-faq
- ItsaCheckmate developers: https://itsacheckmate.com/marketplace/developers
- ItsaCheckmate API FAQ: https://openapi-itsacheckmate.readme.io/page/faq
- Chowly POS integrations: https://chowly.com/pos/
- Chowly pricing (third-party form): https://form.jotform.com/93005564956160
- Otter and POS: https://helpdesk.tryotter.com/hc/en-us/articles/14384991378579-Otter-and-Point-of-Sale-POS-Integration
- KitchenHub API: https://kitchenhub.readme.io/reference/api-overview
- Apideck POS API: https://developers.apideck.com/apis/pos/reference
- Unified.to POS: https://unified.to/pos
