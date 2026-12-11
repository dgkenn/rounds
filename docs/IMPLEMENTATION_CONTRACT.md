# First local milestone and shared implementation contract

Status: implementation in progress; no real integration is certified.

Use Node 24 ES modules, built-in `node:sqlite`, `node:test`, and a browser ES module UI. Avoid a build tool and framework dependency until complexity justifies one. SQLite with WAL and FULL synchronous durability is a local single-host implementation, not a claim of production HA. The browser and backend communicate over same-origin JSON HTTP. The server binds loopback and refuses production mode. All payments/POS effects are simulated and explicitly labeled.

## Backend module

`src/domain.mjs` exports `RoundsService` and `DomainError` (with `status`, `code`, `message`). Constructor accepts `{dbPath, providerPath}`. It exposes `close()` and async `tick({force=false}={})` for recovery and outbox processing. Public methods below take actor `{id,role,venueId}` and enforce authorization themselves (roles customer, bartender, manager). `venueId` is a bar id from `src/venues.mjs` (`oconnors`, `fitzpatricks`). The provider simulator persists independently from the app database for lost-response/restart tests.

- `catalog(venueId)` returns item array, each `{id,name,description,category,price,prepSeconds,available,modifiers:[],requiredModifier:boolean}`. Import supplied menu; keep food/proposed items disabled for this milestone and mark descriptions/prices as prototype data. `config(venueId)` returns `{name,paused,rushMode,posOffline,captureFailure,capacitySeconds,taxBps,customerFee,merchantFee}`.
- `listOrders(actor)` and `getOrder(actor,id)` return orders scoped to venue and (for customer) customer id. Never return claimToken to staff. Customer sees their own claimToken only.
- `checkout(actor,{items:[{itemId,quantity,modifier}],tipBps,customerName,idempotencyKey})` returns order; actor customer. Immutable price snapshot calculated on server. Same key+payload returns same order; key reuse with altered request rejects.
- `claim(actor,id,{version,eligible,claimToken?})` returns order. Explicit eligible=true, authenticated staff, correct version, capacity and atomic ownership; capture only after durable claim. Prevent competing capture/cancellation.
- `prepare(actor,id,{version,itemId,prepared})` updates one order-line id; actor owner only. `serve(actor,id,{version,eligible})` requires all items prepared, confirmed capture, current owner, eligible=true. `confirm(actor,id)` is customer receipt acknowledgment only.
- `transfer(actor,id,{version,ownerId})` owner or manager; valid destinations bartender-a/b. `cancel(actor,id,{version})` customer or manager, authorized/unclaimed only, void operation persisted.
- `refund(actor,id,{version,amount,idempotencyKey})` manager only, integer positive amount <= refundable minus pending reservations. Freeze fulfillment after any refund; partial refund resolution remains a manager concern. Do not pretend item-level refund allocation is implemented.
- `updateConfig(actor,patch)` manager only, validated whitelist paused/rushMode/posOffline/captureFailure/capacitySeconds; no unchecked object merging.
- `dashboard(actor)` manager only returns `{metrics:{orders,captured,refunded,pendingPos,uncertainPayments,ledgerBalance},outbox:[],events:[],reconciliation:[],integrations:[]}`. Money metrics in cents. Settlement stays unverified; balanced ledger != reconciled payout.
- `reconcile(actor)` manager only; compare independent simulator state and ledger, recover unknown operations, report discrepancies; never invent balancing evidence.

Order shape: `{id,venueId,customerId,customerName,items:[{id,itemId,name,unitPrice,quantity,modifier,prepared}],money:{subtotal,tax,tip,customerFee,merchantFee,total},payment:{state,providerId,refunded},ownerId,version,fulfillment,pos:{state,externalId},word,color,number,claimToken?,createdAt,updatedAt,confirmed?}`. Payment states use `authorization_confirmed`, `capture_confirmed`, `capture_outcome_unknown`, `capture_failed`, `voided`, `partially_refunded`, `fully_refunded` etc. Fulfillment uses waiting/preparing/ready/served/cancelled/held. POS uses not_required/pending/synced/blocked. Store ledger as immutable balanced postings, unique capture/refund journals. Capture and POS outbox intent commit atomically.

## HTTP contract / UI

Responses are JSON `{data:...}` or `{error:{code,message}}`. Requests use `X-Rounds-Session` header. Errors preserve DomainError status (400/401/403/404/409/422/503), unknown errors return sanitized 500.

- `POST /api/session` body `{role,staffId?}` returns `{token,actor,mode:'simulation'}`. Local development sessions only, persisted and expiring. Browser stores independent tokens per role. Default bartender-a; allow bartender-b switching. Never send customer id supplied by caller as authentication.
- `GET /api/menu` => `{items,config,mode:'simulation'}` (public).
- `GET /api/orders`, `GET /api/orders/:id` => scoped order(s).
- `POST /api/orders` checkout body above; key comes from browser crypto.randomUUID and remains stable through uncertain HTTP outcomes/reloads.
- `POST /api/orders/:id/claim|prepare|serve|transfer|cancel|refund|confirm` => methods above.
- `GET /api/orders/:id/qr` returns actual SVG QR for owning customer only; encode opaque claim token, no PII. Frontend can fetch as text or blob with session header.
- `GET /api/dashboard`, `POST /api/config`, `POST /api/reconcile`, `POST /api/sync` => manager only.
- `GET /api/health` returns `{mode:'simulation',productionEnabled:false}`.

Frontend files are `public/index.html`, `app.js`, `styles.css`, `storage.js`, `sw.js`, `manifest.webmanifest`, `icon.svg`. Mobile first and desktop responsive, charcoal/lime Rounds visual language; distinct Customer / Bartender / Manager workspaces, compact demo mode label. Display honest empty states (no fabricated activity). IndexedDB holds cart, stable checkout key/payload and confirmed snapshots; service worker caches app shell only, never API responses/tokens. Offline snapshots are read-only; new payments/claims/transfers/prep/handoff blocked until ownership can be revalidated. Food, Black, hardware scan on unsupported browsers, settlement and real Square integration must never appear enabled/verified.

Minimum UI: searchable menu with descriptions/categories/approved modifiers; cart quantities and gratuity plus server pricing; authorize demo order -> identifier and genuine QR -> staff explicit selection/eligibility -> captured queue -> prepare individual items -> match/handoff -> customer confirmation/receipt. Personal queue and grouped drink view derive from same orders. Manager shows pause/Rush/POS outage/capture-failure controls, sync backlog, event trail, actual local ledger metrics, manager refunds, reconciliation and truthful integration states.

## Assigned ownership

- Backend agent: `src/domain.mjs`, `src/db.mjs`, `src/simulator.mjs`, `src/catalog.mjs`, `test/domain.test.mjs`, `test/simulation.test.mjs`.
- Frontend agent: `public/*` only.
- Audit agent: `docs/PROTOTYPE_AUDIT.md` only.
- Root: HTTP server, session storage, Square contract scaffold/tests, HTTP integration tests, package scripts, docs, integration, final verification.

Any API changes must be communicated before use. Tests should include financial duplicate operations, provider ambiguity/restart recovery, competing claims, stale ownership, venue isolation, paused intake and POS failure/replay. Full 40-scenario production certification remains a separate documented gate; do not report it passed without executable evidence.
