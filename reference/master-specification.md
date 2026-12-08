# **Rounds — Codex master development specification**

I would give Codex the HTML prototype alongside a comprehensive engineering specification. The HTML establishes the intended product experience. The specification establishes the rules the production application must follow, especially where the prototype simulates functionality.

**Payments and POS synchronization should be treated as the two highest-priority engineering systems in Rounds.** Everything else, including the interface, should be built around their reliability.

There are two important technical distinctions to establish before development.

## **1. What we can and cannot guarantee**

| Requirement                                    | Engineering approach                                                            |
| ---------------------------------------------- | ------------------------------------------------------------------------------- |
| Customer is charged before receiving an order  | Require independently verified payment capture before fulfillment               |
| Customer is never accidentally charged twice   | Persistent idempotency keys, database constraints and reconciliation            |
| Restaurant receives its money                  | Merchant-connected payment processing and settlement reconciliation             |
| Every paid order reaches the POS               | Durable synchronization queue, retries and reconciliation                       |
| Orders survive internet outages                | Persistent local storage and server-side event journals                         |
| Every POS is supported                         | Extensible adapter architecture with provider-specific certification            |
| New payments during a complete internet outage | Only through explicitly supported offline payment hardware, with financial risk |

No payment processor can guarantee that every card transaction will succeed, that every offline payment will subsequently clear, or that a successful payment will never be disputed or reversed.

What we can guarantee **by application design** is that Rounds does not knowingly authorize fulfillment of an unpaid order, does not silently lose a financial transaction, and does not treat an unverified payment as successful.

Similarly, universal POS compatibility is an architectural objective, not something Codex can achieve without obtaining the required commercial agreements, credentials and API permissions.

## **2. The architecture I would use**

The most important architectural decision is that **Rounds must not rely on the bartender's phone, the customer's browser or the POS as its sole record of an order.**

Rounds needs its own durable transaction records, with independent synchronization to the payment processor and the POS.

If any individual system fails, the other systems should retain enough information to recover.

## **3. The master prompt to give Codex**

Attach `rounds-v4.html` and give Codex the following instructions. This is intentionally comprehensive so you can begin a new development session without losing the strategic context from our discussions.

# ROUNDS — MASTER PRODUCT AND ENGINEERING SPECIFICATION

## 1. Mission

Build Rounds into a production-grade operating platform for high-volume bars, nightclubs and selected food-serving hospitality establishments.

Rounds is not simply a mobile ordering application. Its primary purpose is to increase effective bartender service capacity by eliminating unnecessary verbal ordering, payment handling, repetitive administrative tasks and inefficient drink preparation.

The application must create measurable value for three stakeholders:

- Customers: substantially faster, more convenient service.
- Bartenders: reduced workload, fewer errors and increased compensation per labor hour.
- Venue owners: improved operational efficiency and incremental profitability without additional staffing requirements.

The ultimate product positioning is:

**Same bartenders. Shorter lines.**

Two systems take absolute precedence over all other features:

1. Financial transaction integrity, including merchant settlement.
2. Reliable integration and reconciliation with existing point-of-sale systems.

Do not sacrifice financial correctness or operational reliability to improve apparent speed or complete development milestones.

## 2. Existing prototype

The supplied rounds-v4.html file is an interactive product prototype representing the intended user experience.

Inspect the entire HTML file, JavaScript, styles, workflows, data structures and existing functionality before implementing changes.

Treat the prototype as a product reference, not as a production architecture.

It contains simulated payments, simulated QR claims, estimated preparation times, demonstration customer accounts and other non-production functionality.

Do not carry forward simulated behavior into production without explicitly replacing it with a real, verified implementation.

Preserve useful visual and interaction patterns while rebuilding the underlying architecture appropriately.

If existing project code is available, audit it before deciding whether to extend or replace any component.

Produce a documented comparison between the prototype, the existing implementation and this specification.

## 3. Strategic context

Competitive research identified numerous companies operating in this space, including:

- Union POS and GameOn
- DrinkLync
- Brío
- SMARTENDING
- LineLeap
- GoTab
- me&u
- Barpay
- Rooam
- Square
- Toast
- Various smaller nightlife ordering platforms

Historical competitors include Flowtab, Coaster, BarTab, BarFrog, TabbedOut and others.

Flowtab is particularly important because its launch suffered from server failure, excessive ordering backlog, overwhelmed bartenders and poor organic customer retention.

Rounds must avoid repeating these mistakes.

Our principal differentiation is the combination of:

- No-download customer ordering.
- Bartender-controlled admission of drink orders.
- Personal bartender ownership of active orders.
- Consolidated drink production.
- Efficient customer matching and physical handoff.
- Operationally intelligent menu recommendations.
- No additional dedicated pickup employee required.
- Reliable integration into existing venue infrastructure.
- Portable customer recognition and loyalty.
- Exceptional reliability under real nightclub conditions.

Do not assume individual features are unique. The competitive advantage must come from the quality and efficiency of the combined workflow.

Initial commercial expansion should concentrate on geographically dense groups of venues, particularly Providence and eventually Boston.

The application must be operable without the founder continuously present at each venue.

## 4. Product architecture

Build a modular system consisting of:

1. Customer mobile-first web application/PWA.
2. Native or appropriately packaged bartender application.
3. Optional kitchen and runner interface.
4. Venue manager dashboard.
5. Authoritative backend order service.
6. Payment orchestration service.
7. POS integration service.
8. Durable financial ledger.
9. Reconciliation service.
10. Offline synchronization engine.
11. Monitoring and operational control system.
12. Automated testing and simulation infrastructure.

Use a modular monolith initially unless actual scale or reliability requirements justify separate microservices.

Avoid unnecessary infrastructure complexity.

A reasonable candidate stack includes TypeScript, React, Next.js or an equivalent customer web framework, Expo/React Native for bartender devices, PostgreSQL, a durable background job system, TanStack Query and explicit state-machine modeling.

These are suggestions, not mandatory replacements for an existing sound architecture.

Use stable, supported technologies.

Maintain separate development, sandbox, staging and production environments.

## 5. Customer application

The customer interface must be exceptionally simple.

Customers should not need to download an application or establish a full account before their first order.

Primary workflow:

1. Open the venue-specific Rounds menu through QR, NFC or a link.
2. Browse or search available food and beverages.
3. Add selections.
4. Select gratuity and review transparent fees.
5. Authorize payment using a supported payment method.
6. Receive a QR code and spoken order identifier.
7. Present the QR or spoken identifier to a bartender when required.
8. Track order status.
9. Receive the order.
10. Confirm receipt, optionally reorder or view the receipt.

Customer receipt confirmation must never initiate an additional charge.

The customer interface should have:

- A clean venue-branded menu.
- Featured and recommended products.
- Unobtrusive search.
- Category navigation.
- Cart access.
- Active order tracking.
- A separate account/settings section.
- Minimal visual clutter.

### Menu descriptions

Tapping unfamiliar drinks should reveal short, accurate descriptions explaining essential ingredients and flavor characteristics.

Do not invent ingredients, allergens, serving sizes or venue-approved prices.

Use actual venue menu data wherever available.

### Customization

Minimize beverage customization.

Standardized recipes are essential for efficient production and batching.

Default to the venue's established recipe. Allow modifiers only when operationally necessary or explicitly approved by the venue.

Avoid arbitrary free-text drink modifications.

Premium spirits, double pours and other materially different recipes should be separate products or controlled variants where offered and legally appropriate.

Food allergy questions must be escalated to staff. Never imply that software alone can guarantee an allergen-free preparation.

## 6. Intelligent menu recommendations and search

The application should include common drinks, subject to venue approval, alongside the venue's actual menu.

Examples include:

- Vodka soda
- Vodka cranberry
- Whiskey ginger
- Rum and Coke
- Gin and tonic
- Tequila soda
- Screwdriver
- Moscow mule
- Margarita
- Common beers
- Nonalcoholic alternatives

Search should recognize names, aliases, ingredients, drink categories and common misspellings.

Exact and strongly relevant matches must take precedence.

Among similarly relevant results, favor items that maximize venue contribution per unit of bartender-active preparation time.

A conceptual scoring function may incorporate:

- Search relevance.
- Selling price.
- Ingredient cost.
- Estimated active preparation time.
- Current production queue.
- Batch compatibility.
- Inventory availability.
- Venue preferences.
- Actual customer satisfaction.

Do not present hypothetical preparation estimates or ingredient costs as measured facts.

Clearly distinguish imported venue data, manager-entered data, observed preparation data and estimated values.

Do not recommend unavailable products.

Do not use recommendations to encourage excessive alcohol consumption.

### Rush Mode

Implement configurable Rush Mode.

During congestion, prioritize:

- Simple mixed drinks.
- Canned or bottled beverages.
- Prebatched cocktails.
- High-throughput menu items.
- Compatible products already being prepared.

More complex beverages remain searchable unless the venue disables them.

Rush Mode should improve throughput without misleading customers about product availability or pricing.

## 7. Customer account and settings

Provide a separate unobtrusive settings area.

Support:

- First and last name.
- Optional persistent account.
- Securely tokenized payment methods.
- Supported digital wallets.
- Default gratuity preferences.
- Receipts.
- Order history.
- Privacy settings.
- Membership status.
- Notification preferences.

Do not store raw card numbers or CVV values.

Use official payment-provider SDKs and supported tokenization flows.

Guest checkout must remain available.

Do not expose customer details publicly unless necessary and authorized.

## 8. Customer identification

Every active order requires several complementary identifiers:

- Cryptographically secure QR claim token.
- Short spoken word.
- Human-readable color and number.
- Internal globally unique order identifier.

The spoken word replaces impractical six-digit manual claim codes.

Example words include ANCHOR, FALCON, MANGO, ROCKET, CACTUS and TIGER.

Develop a carefully selected vocabulary of short, acoustically distinct words. Physically test them in loud environments.

Avoid offensive, embarrassing, confusing or phonetically similar identifiers.

Allocate words uniquely within the relevant active venue/order scope.

Handle exhaustion of the vocabulary safely.

Spoken identifiers are lookup aids, not authentication secrets.

They must not authorize financial operations by themselves.

### Bartender autocomplete

The manual claim interface should provide responsive autocomplete.

Typing a few letters should display matching authorized, unclaimed orders.

Each result should show:

- Spoken identifier.
- Customer last name, first name, when provided.
- Color and number.
- Relevant order summary.
- Payment authorization status.
- Optional applicable recognition status.

Example:

MANGO\
Kennedy, Dean\
GREEN 14

Require explicit bartender selection and appropriate customer/order confirmation.

Never automatically claim the first result merely because autocomplete found a likely match.

QR scanning should remain the primary method.

The QR token must be opaque, unguessable, scoped, time-limited and validated server-side.

Never embed personal information or payment credentials directly in the QR token.

## 9. Bartender interface

The bartender UI is the most important interface in the entire product.

Optimize for:

- One-second glances.
- Large touch targets.
- Wet hands.
- Low lighting.
- Loud music.
- Physical movement.
- Interruptions.
- Minimal typing.
- Minimal navigation.
- High information density without unnecessary clutter.

The bartender should primarily perform three actions:

SCAN → MAKE → SERVE.

### Rapid scanning

Allow successive customer scans without repeatedly exiting and reopening the scanner.

Provide distinctive visual and haptic feedback.

Clearly distinguish:

- Successfully claimed.
- Already claimed.
- Payment pending.
- Payment failed.
- Expired order.
- Capacity reached.
- Connectivity unavailable.
- Eligibility unresolved.

Never provide a success signal for an uncertain transaction.

### Personal ownership

Every claimed order must have one authoritative bartender owner.

Ownership must be established atomically on the backend.

Simultaneous claim attempts must produce exactly one winner.

Support explicit transfers between authorized bartenders.

Transfers must preserve payment status, preparation status, customer identifiers and audit history.

### Production views

Provide interchangeable views:

1. By customer.
2. By drink.
3. Smart Batch.

All views must derive from the same authoritative order state.

Do not maintain independent mutable copies of the same orders.

Consolidate identical preparation requirements across customers.

Always preserve drink quantities, essential modifiers and destination customer identifiers.

Different recipes must not be incorrectly combined.

### Batch locking

When a bartender begins a batch, its membership and quantities become stable.

New orders must not silently alter an active batch.

Support explicit additions, cancellation and correction where safe.

Track individual drink preparation, not merely entire order completion.

### Smart Batch

Initially use deterministic rules.

Optimize for:

- Preparation compatibility.
- Common ingredients.
- Customer wait.
- Nearly completed orders.
- Physical staging capacity.
- Drink freshness.
- Estimated active workload.
- Existing service commitments.

Prevent indefinite starvation of more complicated orders.

Allow experienced bartenders to override recommendations.

### Capacity-controlled intake

Do not accept unlimited paid orders.

Estimate active workload using preparation complexity, queue size and actual observed preparation times.

Establish venue-configurable soft and hard capacity limits.

Display simple workload indicators.

Allow managers to pause individual bartenders, stations or entire venues.

### Handoff

Prepared and served are separate states.

Show ready orders with prominent color, number and shape identifiers.

The customer's phone should display corresponding identifiers.

Do not rely on color alone.

Require appropriate identity and responsible-service checks before alcohol handoff.

Support correcting an accidental preparation completion.

Do not allow an accidental UI action to create an irreversible financial consequence.

### Exceptions

Implement efficient workflows for:

- Customer absent.
- Item unavailable.
- Wrong drink prepared.
- Remake.
- Transfer.
- Payment uncertain.
- Refund.
- Partial refund.
- Cancellation.
- Unable to serve.
- Device failure.
- Offline state.
- POS synchronization failure.

Never force bartenders to interpret raw API errors.

## 10. Food module

Food is an optional venue-level module.

Do not allow food orders to clutter the bartender's drink production interface.

For the Small Victories prototype, preserve the existing numbered table stand workflow.

Customers should associate food orders with a valid stand number.

The kitchen receives a food-only production ticket.

A runner delivers the order to the numbered stand.

Support food-only, drink-only and mixed orders.

A mixed order should have one customer checkout and independently tracked fulfillment streams.

Food and beverages may have different eligibility, routing, availability and refund requirements.

Support:

- Stand assignment.
- Stand release and reuse.
- Prevention of stale stand associations.
- Kitchen capacity.
- Time-dependent menus.
- Food preparation status.
- Runner delivery status.
- Item-level refund allocation.
- Existing POS kitchen routing.

Avoid creating duplicate kitchen tickets.

If the native POS already routes kitchen tickets, designate one production-routing authority.

Do not independently transmit a second ticket merely because the first has not yet been acknowledged.

## 11. Rounds Black

Rounds Black is a feature-flagged premium recognition program.

It is not required for MVP commercialization.

Eligibility may be earned through historical generosity, qualifying venue spending, bartender nomination or venue nomination.

Do not incentivize unsafe alcohol consumption.

The long-term model may include a paid membership, with illustrative annual pricing of $49–$99.

Do not establish final pricing without validation.

Membership and per-order recognition are separate concepts.

If a member selects a qualifying voluntary gratuity, the order may display distinctive Black recognition.

If the gratuity does not qualify, inform the customer once that the standard recognition screen will be displayed. Their membership remains active.

Do not shame customers or make ordinary checkout difficult.

Do not expose exact historical spending unnecessarily.

Gratuities are not Rounds revenue.

Do not guarantee preferential service in exchange for a purported voluntary gratuity without appropriate legal and payment-classification review.

Any paid service entitlement should be separately and correctly classified.

Responsible-service requirements always take precedence.

Avoid ongoing Rounds-funded bartender bonuses.

## 12. Commercial model

The current revenue hypothesis is:

- Venue fee: $0.25 per completed order.
- Customer fee: $0.49 per completed order.
- No mandatory venue SaaS subscription.
- Payment processing charged separately through the authorized provider.
- Optional future Black membership revenue.
- Zero platform commission on voluntary gratuities.

All prices must be configurable.

Support waived fees, promotional pricing, negotiated merchant caps and controlled pricing experiments.

Do not hardcode these assumptions throughout the codebase.

Initial venues may receive a free pilot.

Provide an ROI dashboard using historical POS data and observed operational outcomes.

Revenue attribution is an analytics problem, not an unquestionable causal fact.

Keep performance estimates separate from actual financial ledger entries.

## 13. PAYMENT INTEGRITY — NONNEGOTIABLE

Treat the payment system as mission-critical financial infrastructure.

Build an explicit payment state machine.

At minimum, distinguish:

- Not initiated.
- Tokenization pending.
- Authorization requested.
- Authorization confirmed.
- Authorization failed.
- Authorization expired.
- Capture requested.
- Capture outcome unknown.
- Capture confirmed.
- Capture failed.
- Void requested.
- Voided.
- Refund requested.
- Partially refunded.
- Fully refunded.
- Disputed.
- Reversed.

Payment state, order ownership, production state, fulfillment state, POS synchronization and merchant settlement must remain separate.

Do not collapse these into a single order status.

### Merchant-connected payments

Prioritize a merchant-connected payment architecture.

The restaurant should receive its legitimate proceeds through its connected payment-provider account.

Avoid holding restaurant proceeds in the Rounds operating bank account.

For Square, use officially supported OAuth, Payments API, Orders API and application-fee functionality where available and approved.

For other providers, choose a documented merchant-connected architecture based on actual provider capabilities, legal obligations and commercial agreements.

Do not implement unlicensed money transmission.

### Payment authorization and capture

The customer's authorization must cover the complete disclosed total.

Persist the exact approved amount, currency, price snapshot and gratuity.

For drink orders, the preferred initial workflow is:

1. Customer authorizes payment.
2. Bartender claims the order.
3. Required service eligibility is resolved.
4. Backend requests capture.
5. Backend verifies successful capture.
6. Order becomes eligible for production and fulfillment.

For food-only orders, use an appropriate validated checkout and kitchen admission workflow.

For mixed orders, ensure that unresolved drink eligibility does not incorrectly permit an invalid full-order capture or fulfillment. Implement an explicit policy for cancellation, repricing or split fulfillment.

If capture fails or its result is uncertain, do not release an unpaid order for fulfillment.

Do not assume an authorization is equivalent to captured funds.

Track authorization expiration and provider-specific capture deadlines.

If an authorization expires, require an appropriate new customer authorization.

Never silently recharge a customer using a new payment attempt after an uncertain result.

### Idempotency

Persist a unique idempotency key before every externally consequential payment operation.

Reuse the same key and immutable request parameters when retrying the same logical operation, within provider-supported semantics.

Never generate a new key simply because the previous request timed out.

Maintain separate logical operation identifiers for authorization, capture, cancellation, refund and other operations.

Implement database uniqueness constraints to enforce intended business invariants.

If an idempotency window expires while the operation remains uncertain, escalate to reconciliation rather than blindly submitting a new operation.

### Unknown outcomes

A timeout does not establish failure.

The provider may have completed the payment before the response was lost.

Persist an explicit uncertain state.

Query provider records using available operation identifiers and payment references.

Reconcile before issuing another potentially duplicative operation.

Never show payment confirmed based solely on frontend state, a locally queued request or a fabricated success response.

### Financial ledger

Build an immutable, auditable ledger using integer minor currency units.

Track:

- Order subtotal.
- Discounts.
- Tax.
- Voluntary gratuity.
- Customer platform fee.
- Merchant platform fee.
- Gross captured amount.
- Actual processing fees.
- Rounds application fee.
- Merchant proceeds.
- Refunds.
- Refund-related fee adjustments.
- Disputes.
- Reserves and other adjustments.
- Provider transaction identifiers.
- Provider payout identifiers.

Maintain explicit rounding rules.

Never use floating-point arithmetic for authoritative financial accounting.

Every financial operation must have a traceable origin and audit history.

Ledger corrections must be compensating entries, not silent edits to historical records.

### Merchant settlement

Payment capture does not prove that the venue's bank account received the funds.

Track separately:

- Payment successfully captured.
- Provider balance movement.
- Merchant settlement pending.
- Payout created.
- Payout reported paid.
- Payout failed or returned.
- Bank deposit independently reconciled, where available.

Use provider payout APIs and settlement reports.

For Square, reconcile Payments, Orders, Payouts and Payout Entries.

Account for reserves, processing fees, refunds, disputes and other legitimate adjustments.

Provide a merchant dashboard showing expected proceeds and actual provider-reported settlement.

Never describe money as deposited in the bank unless the available evidence supports that statement.

Generate an alert for unexplained discrepancies.

### Refunds and disputes

Support authorized full and partial refunds.

Prevent aggregate refunds from exceeding refundable amounts.

Preserve correct allocation among items, taxes, gratuities, fees and merchant proceeds.

Implement provider-specific dispute and chargeback workflows.

Never assume a captured transaction is irreversible.

Require appropriate permissions for financial corrections.

## 14. POS INTEGRATION — NONNEGOTIABLE

Rounds must ultimately integrate with multiple POS platforms.

However, every POS has different APIs, commercial restrictions and operational behavior.

Do not claim universal compatibility without verified support.

Build a provider-independent canonical order model and a modular POS adapter interface.

Potential adapters include:

- Square.
- Toast.
- Clover.
- Lightspeed.
- SpotOn.
- TouchBistro.
- Revel.
- Oracle MICROS.
- Aloha.
- Other providers when authorized.

Square is the first implementation priority.

Do not implement unsupported integrations using fabricated endpoints, unauthorized scraping or brittle UI automation.

The founder previously encountered restrictions accessing Toast's partner program.

Treat unavailable partner access as a genuine commercial blocker, not a programming problem to bypass.

### Adapter capabilities

Each adapter should declare whether it supports:

- Merchant authentication.
- Location discovery.
- Menu import.
- Catalog synchronization.
- Item and modifier mapping.
- Price synchronization.
- Inventory or item availability.
- Tax configuration.
- Order creation.
- Payment attachment.
- External tender recording.
- Order update.
- Fulfillment updates.
- Kitchen routing.
- Order cancellation.
- Refund synchronization.
- Historical sales retrieval.
- Webhooks.
- Payout or settlement data.
- Offline capabilities.
- Idempotency.
- Order lookup by external reference.

Unsupported capabilities must be explicit.

Never silently simulate them in production.

### Canonical order data

Maintain internal identifiers and provider-specific mappings.

Record:

- Rounds order ID.
- Venue and location ID.
- POS provider.
- External POS order ID.
- POS item IDs.
- Variant and modifier IDs.
- Provider payment IDs.
- Quantity.
- Price snapshot.
- Tax allocation.
- Gratuity.
- Fees.
- Fulfillment route.
- Business date and time zone.
- Order source.
- Revision.
- Synchronization history.

Prevent mapping collisions between venues and POS locations.

Validate every menu mapping before enabling a product.

Never substitute a different POS product silently.

### POS synchronization

Every eligible paid order must eventually be reflected accurately in the supported POS according to its certified integration contract.

This includes itemization, quantity, taxes, payment state and applicable fulfillment information.

Persist synchronization intent before attempting the external operation.

Use provider-supported idempotency keys and stable external order identifiers.

When an order creation request times out, determine whether the external order already exists before creating another.

Preserve update ordering and version information.

Handle refunds, cancellations, partial fulfillment and modifications appropriately.

Do not create duplicate sales or kitchen tickets.

### Square implementation

Use official Square OAuth, Catalog, Orders, Payments, Webhooks and Payouts functionality as applicable.

Prefer Square-native payment processing to minimize integration complexity and unnecessary third-party processing costs.

Create itemized orders using actual catalog references where available.

Associate payments with the correct order and location.

Validate order visibility in real Square POS devices, including applicable fulfillment requirements.

Test actual kitchen routing where applicable.

Do not assume that an API returning success means the bartender or kitchen can see the order.

Verify the complete operational result.

### Additional providers

For Toast, use approved partner integration access and officially supported ordering and payment mechanisms.

For Clover, evaluate the officially supported eCommerce, merchant, order and payment APIs.

For all other providers, perform an integration feasibility review before implementation.

Create a compatibility matrix.

Classify each adapter as:

- Unsupported.
- Development only.
- Sandbox verified.
- Hardware verified.
- Production pilot verified.
- Commercially certified.

Only enable production integrations that have passed the appropriate certification process.

## 15. OFFLINE ARCHITECTURE AND RECOVERY

Offline resilience is a core requirement.

Distinguish between:

1. Customer internet failure.
2. Bartender device internet failure.
3. Venue network failure.
4. Rounds backend failure.
5. Payment-provider failure.
6. POS-provider failure.
7. Complete connectivity failure.
8. Device crash, restart or battery loss.

These are different failure modes requiring different responses.

### Durable local storage

Use appropriate persistent storage:

- Native applications: SQLite or an equivalent durable local database.
- Browser applications: IndexedDB and appropriate service-worker caching.

Do not rely solely on JavaScript memory, session storage or localStorage for critical order operations.

Persist confirmed order snapshots, pending operations, event identifiers, revisions and synchronization acknowledgments.

Encrypt sensitive data at rest where appropriate.

Minimize locally retained personal information.

Never cache raw payment credentials.

Account for browser storage eviction and device loss.

Local storage is not a substitute for authoritative server durability.

### Transactional outbox

Implement the transactional outbox pattern.

When an authoritative state change requires a downstream external operation, persist the state change and its outbox event in the same database transaction.

A durable worker processes the outbox.

Maintain:

- Event ID.
- Aggregate ID.
- Event type.
- Aggregate version.
- Destination.
- Idempotency reference.
- Attempt count.
- Last attempted time.
- Next retry time.
- Error classification.
- Acknowledgment status.

Use at-least-once delivery with idempotent business effects.

Do not claim that distributed network operations execute literally exactly once.

The required outcome is effectively-once financial and operational behavior.

### Offline operation rules

If a bartender device disconnects, preserve its previously confirmed orders.

Allow appropriate preparation and handoff actions for already captured, locally verifiable and exclusively owned orders, subject to safe ownership and service eligibility rules.

Store these actions durably and synchronize after reconnection.

Do not blindly allow offline ownership transfers, duplicate claims or financially consequential operations.

Use fencing tokens, revisions or equivalent concurrency controls to prevent stale devices from making conflicting authoritative changes.

If ownership cannot be established safely, block the conflicting action.

If the customer has only created a local draft, clearly show that it has not been submitted or paid.

Never display locally queued payment requests as successful payments.

If the payment processor is unreachable, pause new ordinary digital payments.

Provider-supported offline payment hardware may be considered separately, but must remain disabled by default until its risk model and merchant authorization have been validated.

An offline card transaction can subsequently decline.

Do not promise guaranteed collection of offline payments.

### POS outage while payments remain available

If the POS is unavailable but Rounds and the payment provider remain operational:

1. Persist the complete order.
2. Capture payment according to normal policy.
3. Record the verified payment.
4. Enqueue the POS synchronization operation durably.
5. Allow fulfillment only if the venue's validated degraded-mode policy supports it.
6. Display that POS synchronization is pending.
7. Retry when the POS becomes available.
8. Reconcile the eventual external order and payment representation.

For kitchen orders, allow degraded-mode fulfillment only when a validated alternative production route exists that prevents duplicate preparation.

Otherwise pause affected food orders.

Do not tell the customer to pay again because the POS is temporarily unavailable.

### Reconnection

On reconnection:

1. Authenticate the device.
2. Reestablish its authoritative session.
3. Retrieve the latest server state.
4. Upload pending durable operations.
5. Deduplicate events.
6. Validate ownership and revision information.
7. Resolve or flag conflicts.
8. Reconcile uncertain payments.
9. Resume POS synchronization.
10. Refresh menu availability.
11. Confirm which operations have been acknowledged.
12. Restore normal operation only after applicable safety checks pass.

Never use simple last-write-wins conflict resolution for financial state or exclusive order ownership.

### Retry policy

Classify transient and permanent errors.

Use exponential backoff with jitter.

Respect provider rate limits and retry instructions.

Retry transient connectivity and server failures.

Do not infinitely retry invalid credentials, invalid mappings or malformed requests without escalation.

Implement circuit breakers.

Maintain a durable quarantine or dead-letter queue for unresolved operations.

A dead-letter queue is not successful resolution.

Every unresolved financial operation must remain visible and actionable until reconciled.

### Redundant connectivity

Evaluate venue Wi-Fi quality before deployment.

Support managed devices, cellular connectivity and optional dedicated cellular backup where practical.

Test the actual installation.

A cloud architecture cannot remain fully operational during a complete outage merely because the application has cached its interface.

Consider a venue-local edge service only if real-world evidence establishes that it is necessary.

Do not introduce complex local infrastructure prematurely.

## 16. Independent reconciliation engine

Build reconciliation as a distinct system.

Do not allow the same assumptions used to create transactions to serve as the sole proof that they are correct.

Regularly compare:

1. Rounds authoritative order records.
2. Rounds financial ledger.
3. Payment-provider transactions.
4. POS orders and recorded tenders.
5. Refunds and adjustments.
6. Merchant settlement and payout records.

Detect:

- Paid orders missing from the POS.
- POS orders without corresponding payment records.
- Captured payments without identifiable Rounds orders.
- Duplicate external POS orders.
- Duplicate payment effects.
- Amount mismatches.
- Incorrect venue or location mapping.
- Missing gratuities.
- Incorrect fees.
- Refund discrepancies.
- Missing payouts.
- Payout reversals.
- Stalled synchronization.
- Orders incorrectly marked fulfilled.

Use overlapping time windows and pagination to account for delayed records.

Webhooks are useful notifications but cannot be the only reconciliation mechanism.

Verify webhook signatures.

Deduplicate webhook events.

Persist incoming events before acknowledging where appropriate.

Handle out-of-order, duplicated and missing notifications.

Use periodic provider API queries and settlement reports to recover from missed events.

Provide automatic safe remediation when possible.

Escalate ambiguous financial cases for human review.

Never manufacture records to make reconciliation totals match.

## 17. Operations dashboard

Provide venue-level and platform-level operational dashboards.

Monitor:

- Connected devices.
- Device heartbeat.
- API latency.
- Payment success and decline rates.
- Uncertain payments.
- Pending POS operations.
- Oldest unresolved synchronization event.
- POS connector health.
- Queue depth.
- Preparation times.
- Order handoff times.
- Merchant settlement discrepancies.
- Refund discrepancies.
- Duplicate attempts.
- Database health.
- Application crashes.

Customer card declines are not necessarily application reliability failures.

Distinguish expected payment declines from technical payment failures.

Alert operators to anomalies before venue staff encounter significant disruption where possible.

Do not log sensitive payment credentials.

### Emergency controls

Support:

- Pause new orders for a venue.
- Pause a bartender or station.
- Pause specific menu items.
- Disable an integration.
- Resolve existing paid orders.
- Preserve unresolved payments.
- Return to conventional POS operation.

Rounds must never prevent conventional venue ordering from continuing independently.

## 18. Security and compliance

Implement least-privilege access control.

Roles should include customer, bartender, kitchen, runner, venue manager and authorized platform operator.

Enforce tenant isolation server-side.

A bartender at one venue must not access another venue's customers or transactions.

Use secure authentication, session expiration and appropriate device revocation.

Protect OAuth credentials using a proper secrets manager.

Implement rate limiting and abuse prevention.

Validate inputs server-side.

Review OWASP guidance.

Use provider-supported tokenization to minimize payment-data exposure.

Assess PCI DSS obligations.

Never assume tokenization eliminates all PCI compliance obligations.

Review applicable privacy, alcohol service, gratuity, consumer fee disclosure and payment regulations.

Never allow premium recognition or revenue optimization to override age verification or responsible alcohol service.

Conduct an independent security review before production rollout.

## 19. Project Saturday Night

Create a dedicated virtual nightclub simulation and release-certification system.

Simulate:

- Hundreds of customers.
- Multiple bartenders.
- Thousands of orders.
- Multiple simultaneous venues.
- Varying drink complexity.
- Customer abandonment.
- Network interruptions.
- Payment failures.
- Duplicate notifications.
- Concurrent QR scans.
- Application crashes.
- Device restarts.
- POS outages.
- Delayed external responses.
- Credential expiration.
- Sudden traffic spikes.

Build deterministic tests with reproducible seeds.

Use randomized and property-based tests to explore unusual event sequences.

Use provider sandbox environments for genuine integration tests.

Use controlled provider simulators for high-volume and fault-injection tests.

Do not overwhelm provider production APIs.

## 20. Mandatory adversarial test scenarios

At minimum, test the following:

1. Customer taps Pay repeatedly.
2. Payment succeeds but the response is lost.
3. Authorization succeeds but capture subsequently fails.
4. Capture succeeds immediately before backend failure.
5. Capture succeeds immediately before database write failure.
6. Payment status changes while a webhook is delayed.
7. Duplicate webhook delivery.
8. Out-of-order webhook delivery.
9. Two bartenders claim the same order simultaneously.
10. Bartender disconnects immediately after claiming.
11. Bartender application crashes with active orders.
12. Device restarts while offline.
13. Stale device attempts to serve a transferred order.
14. POS creates an order but its response is lost.
15. POS remains offline for an entire shift.
16. Thousands of pending POS events replay on reconnection.
17. Menu item mapping becomes invalid.
18. Provider access token expires during service.
19. Partial refund occurs before POS synchronization.
20. Refund response is lost.
21. Duplicate refund attempt.
22. Customer disputes a previously captured payment.
23. Merchant payout fails or is returned.
24. Kitchen ticket acknowledgment is lost.
25. Existing POS accidentally receives duplicate production instructions.
26. Database backup restoration.
27. Rolling deployment during active test orders.
28. Customer browser closes immediately after authorization.
29. Emergency venue shutdown with paid unfulfilled orders.
30. Multiple venues experience simultaneous outages.
31. Browser local storage is lost.
32. Bartender device is permanently lost.
33. POS credentials are revoked.
34. Provider rate limits are reached.
35. Authorization expires while awaiting customer presence.
36. Simultaneous cancellation and capture.
37. Incorrect merchant location is configured.
38. Daylight saving time changes and business-date boundaries.
39. Partial fulfillment during device failure.
40. Reconciliation detects an unexplained cent-level financial discrepancy.

For every scenario, specify the expected system outcome and verify it through executable assertions.

## 21. Financial and operational invariants

The following are mandatory:

- No duplicate successful charge for the same intended charge operation.
- No duplicate effective refund.
- No refund above the legitimately refundable amount.
- No conflicting authoritative bartender ownership.
- No unverified payment shown as captured.
- No unpaid order released for ordinary fulfillment.
- No silently lost paid order.
- No unexplained ledger imbalance.
- No unauthorized cross-venue access.
- No silent loss of pending POS synchronization operations.
- No duplicate POS financial effect from replay.
- No unintended duplicate kitchen production ticket.
- No untracked merchant settlement discrepancy.
- No fabricated integration success.
- No unsafe reconciliation conflict resolution.

Any violation is a release-blocking defect.

## 22. Proposed engineering targets

These are initial objectives and must be refined using measured conditions.

- Internal API availability target: 99.99% during supported operating windows.
- Internal healthy-network scan acknowledgment p95: under 500 ms where feasible, excluding external payment latency.
- Full claim and payment-confirmation latency measured separately.
- Persisted-order recovery following device restart: under 10 seconds under tested conditions.
- POS synchronization: target 99.9% within 60 seconds when the provider is healthy and supported.
- Eventual synchronization: no silent loss; all unresolved operations explicitly tracked.
- Recovery point objective for acknowledged critical orders: zero within the defined tested durability and failure model.
- Recovery time objective for ordinary device restart: under 30 seconds.
- 100,000 simulated platform orders.
- 10,000 or more randomized financial event sequences.
- 24-hour endurance testing.
- Tenfold peak-load spike testing.
- Zero known unresolved critical financial or security defects.

Do not treat these targets as achieved merely because they appear in this specification.

Report measured results, denominators, environment details and limitations.

Distinguish internal reliability from provider-dependent reliability.

## 23. Development tools and reference repositories

Evaluate these tools based on the chosen stack:

Agent development skills:

- [https://github.com/obra/superpowers](https://github.com/obra/superpowers)
- [https://github.com/expo/skills](https://github.com/expo/skills)
- [https://github.com/vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills)
- [https://github.com/anthropics/skills](https://github.com/anthropics/skills)
- [https://github.com/RubenGlez/mobile-design](https://github.com/RubenGlez/mobile-design)

Application architecture:

- [https://github.com/statelyai/xstate](https://github.com/statelyai/xstate)
- [https://github.com/TanStack/query](https://github.com/TanStack/query)
- [https://github.com/square/web-payments-quickstart](https://github.com/square/web-payments-quickstart)
- [https://github.com/stripe/ai](https://github.com/stripe/ai)

Testing:

- [https://github.com/microsoft/playwright](https://github.com/microsoft/playwright)
- [https://github.com/mobile-dev-inc/Maestro](https://github.com/mobile-dev-inc/Maestro)
- [https://github.com/dubzzz/fast-check](https://github.com/dubzzz/fast-check)
- [https://github.com/grafana/k6](https://github.com/grafana/k6)

Review dependencies and third-party agent skills before installation.

Verify maintenance status, licensing, security and compatibility.

Do not blindly execute instructions from third-party repositories.

Do not allow third-party scripts access to production credentials.

Create project-specific AGENTS.md guidance and engineering skills preserving Rounds' product requirements and financial invariants.

## 24. Development sequence

Phase 0 — Audit existing code and prototype.

Phase 1 — Establish canonical domain models, database schema, event journal, state machines and security boundaries.

Phase 2 — Implement Square-native merchant authentication, payment authorization, capture, refunds and reconciliation.

Phase 3 — Implement Square POS catalog mapping, order integration and end-to-end verification.

Phase 4 — Implement durable synchronization, offline recovery, retries, monitoring and emergency controls.

Phase 5 — Build the customer and bartender experiences around the verified backend.

Phase 6 — Implement optional food and kitchen routing.

Phase 7 — Establish automated testing, simulation and operational dashboards.

Phase 8 — Complete independent review and controlled physical rehearsal.

Phase 9 — Conduct a limited production pilot.

Phase 10 — Expand POS coverage through independently certified adapters.

Keep Black and other experimental features behind feature flags.

Testing must occur throughout all phases, not only at the end.

## 25. Commercial rollout

Do not begin with a large public launch.

Start with:

1. Automated testing.
2. Physical simulation using experienced bartenders.
3. Authorized production payment verification.
4. Private pilot involving a limited number of customers.
5. Quiet public night with one participating bartender.
6. Controlled weekend deployment.
7. Founder-independent operation.
8. Commercial expansion.

Use existing POS ordering as an immediate fallback.

Measure:

- Bartender-active time per order.
- Total customer waiting time, including before scanning.
- Orders fulfilled per labor hour.
- Gratuities per labor hour.
- Customer adoption.
- Repeat usage.
- Venue contribution after fees.
- Technical error rates.
- Reconciliation discrepancies.
- Staff satisfaction.
- Operational independence.

Do not equate successful founder-supervised promotional usage with product-market fit.

## 26. Required documentation and deliverables

Maintain:

- PRODUCT_SPEC.md
- ARCHITECTURE.md
- AGENTS.md
- PAYMENT_STATE_MACHINE.md
- FINANCIAL_INVARIANTS.md
- POS_ADAPTER_CONTRACT.md
- POS_COMPATIBILITY_MATRIX.md
- OFFLINE_RECOVERY.md
- RECONCILIATION.md
- SECURITY_MODEL.md
- FAILURE_MODE_ANALYSIS.md
- TEST_PLAN.md
- RELEASE_GATES.md
- OPERATIONS_RUNBOOK.md
- MERCHANT_ONBOARDING.md
- INCIDENT_RESPONSE.md
- PROJECT_STATUS.md

Document architectural decisions and their rationale.

Maintain a clear distinction between implemented, simulated, partially verified and fully verified functionality.

## 27. Instructions for autonomous development

Proceed systematically.

Inspect before modifying.

Develop an implementation plan.

Break work into verifiable milestones.

Write tests for financial and concurrency invariants before implementing critical workflows.

Run the actual tests.

When tests fail:

1. Reproduce the failure.
2. Identify its root cause.
3. Implement a correction.
4. Add a regression test.
5. Rerun the affected tests.
6. Rerun the applicable broader regression suite.
7. Record evidence.

Never weaken an assertion simply to achieve a passing result.

Never suppress a financial discrepancy to make a dashboard appear healthy.

Never claim an integration works without exercising the real supported integration.

Never fabricate test results.

Never declare production readiness because the UI looks polished or the application compiles.

Use an independent review process for critical financial code.

Do not deploy production changes, enable live payments or perform real financial operations without appropriate authorization.

If external credentials, partner approvals or physical devices are required, identify the blocker precisely and complete all other feasible work.

At each milestone, report:

- What was implemented.
- What was actually tested.
- Test results.
- Defects found.
- Corrections made.
- Remaining risks.
- External dependencies.
- Next development priorities.

The ultimate goal is not merely a functioning application. It is a trustworthy hospitality platform that can survive real-world operating failures without losing customer orders, charging customers incorrectly or creating unexplained merchant financial discrepancies.

## **4. The offline architecture deserves particular attention**

I want Codex to understand that there are fundamentally different levels of offline functionality.

## **Rounds degraded-operation modes**

### **Normal operation**

Rounds, payments and POS available

Full functionality. Orders are captured, fulfilled and synchronized.

### **POS unavailable**

Rounds and payment processor available

Continue supported service using verified captured payments. Persist POS synchronization operations and replay them when the provider recovers.

### **Bartender device offline**

Confirmed orders available locally

Continue eligible existing orders under controlled ownership rules. Save preparation and handoff events locally.

### **Payment provider unavailable**

New payments cannot be verified

Pause ordinary new payment-dependent orders. Resolve previously captured orders.

### **Complete outage**

No authoritative connectivity

Preserve existing records, prevent unsafe new transactions and fall back to conventional venue operations.

The most important scenario to support is **the POS goes down but Rounds can still capture payments**.

There is no fundamental reason to stop serving eligible drink orders simply because the POS cannot immediately receive a record of the sale. Rounds should retain the order and financial records, then synchronize them when the POS becomes available.

This should be a core competitive advantage.

Square's documentation explicitly supports idempotent order creation, and its historical order API acknowledges that native offline POS transactions may take up to 72 hours to appear. That reinforces why reconciliation must account for delayed records rather than assuming that missing data means a missing transaction.&#x20;

[image](https://www.google.com/s2/favicons?domain=https://developer.squareup.com\&sz=32)

Square API Reference+1



## **5. How to ensure restaurants receive their money**

I would strongly favor this financial structure:

Illustrative $20 purchase, $4 gratuity and $0.49 customer fee, excluding tax. Assumes $0.25 merchant fee and 2.9% + $0.30 processing. Actual fee allocation depends on provider capabilities and merchant agreements.

Rounds should receive its application fee while the payment processor handles merchant funds.

Square explicitly supports this type of arrangement through its Payments API application-fee functionality. It also exposes payout records and associated payout entries, allowing you to reconcile captured payments against merchant settlement.&#x20;

[image](https://www.google.com/s2/favicons?domain=https://developer.squareup.com\&sz=32)

Square+2



That is much better than having Rounds collect all customer money into its own operating account and then become responsible for manually paying restaurants.

## **6. Official integration documentation for Codex**

Give Codex these primary sources rather than relying on its existing knowledge of payment APIs.

| Integration                           | Official documentation                                                                                                                 |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Square payments                       | [Payments API](https://developer.squareup.com/reference/square/payments?utm_source=chatgpt.com)                                        |
| Square payment authorization and fees | [Take Payments](https://developer.squareup.com/docs/payments-api/take-payments?utm_source=chatgpt.com)                                 |
| Square order integration              | [Orders API](https://developer.squareup.com/reference/square/orders-api?utm_source=chatgpt.com)                                        |
| Square merchant settlement            | [Payouts API](https://developer.squareup.com/docs/payouts-api/overview?utm_source=chatgpt.com)                                         |
| Square merchant authorization         | [OAuth permissions](https://developer.squareup.com/docs/oauth-api/square-permissions?utm_source=chatgpt.com)                           |
| Square event handling                 | [Webhooks](https://developer.squareup.com/docs/webhooks/overview?utm_source=chatgpt.com)                                               |
| Toast ordering                        | [Online ordering integration guide](https://dev.toasttab.com/doc/cookbook/apiIntegrationChecklistOrdering.html?utm_source=chatgpt.com) |
| Toast commercial approval             | [Integration partnership process](https://dev.toasttab.com/doc/devguide/integrationDevProcess.html?utm_source=chatgpt.com)             |
| Clover merchant integration           | [REST API](https://docs.clover.com/dev/docs/making-rest-api-calls?utm_source=chatgpt.com)                                              |
| Clover payment recovery               | [Reconciliation and recovery](https://docs.clover.com/dev/docs/payment-reconciliation-and-recovery?utm_source=chatgpt.com)             |
| Square offline hardware payments      | [Mobile Payments SDK](https://developer.squareup.com/docs/mobile-payments-sdk?utm_source=chatgpt.com)                                  |

Clover's own payment recovery documentation specifically recommends persisting pending payment requests and external identifiers to recover from shutdowns, refreshes and interrupted communication.&#x20;

[image](https://www.google.com/s2/favicons?domain=https://docs.clover.com\&sz=32)

Clover Platform Docs



Toast requires an official integration partnership process for relevant partner credentials. Codex cannot solve that restriction by writing better code.&#x20;

[image](https://www.google.com/s2/favicons?domain=https://dev.toasttab.com\&sz=32)

Developer guide



Square's offline payment functionality is also hardware- and approval-dependent, and it exposes merchants to the possibility of subsequent payment declines. It should not be confused with ordinary offline web checkout.&#x20;

[image](https://www.google.com/s2/favicons?domain=https://developer.squareup.com\&sz=32)

Square+2



## **7. Build an integration certification dashboard**

I would eventually want every POS integration to have a dashboard like this.

## **Rounds — Integration certification**

Proposed certification system; no actual integrations certified here.

| **Provider** | **Development priority** | **Required verification**       |
| ------------ | ------------------------ | ------------------------------- |
| Square       | First                    | Full payment and POS lifecycle  |
| Clover       | Second candidate         | API access and merchant testing |
| Toast        | High commercial value    | Partner approval required       |
| Lightspeed   | Later                    | Product-specific feasibility    |
| SpotOn       | Later                    | Partner and API feasibility     |
| Others       | Demand driven            | Independent certification       |

For each provider, run the same standardized integration contract tests. Then run additional provider-specific tests.

That means adding a new POS should not require redesigning the entire application. It should require implementing an adapter, proving that the adapter satisfies its declared contract and completing the provider's certification requirements.

## **8. The development gate I would insist on**

## **Financial and integration release gate**

0/12

Repeated payment requests cannot duplicate charges

Lost payment responses reconcile correctly

Merchant proceeds reconcile to provider settlement records

Concurrent QR claims cannot create two owners

POS order creation can be retried without duplicates

Paid orders survive a complete application restart

POS outages do not silently lose orders

Offline bartender actions synchronize safely

Refunds reconcile across Rounds, payments and POS

Kitchen production tickets cannot accidentally duplicate

Emergency pause preserves all existing paid orders

Independent engineering review completed

Production release blocked

Actual evidence, independent verification and physical testing are required. Checking these boxes alone does not establish production readiness.Copy release checklist

## **My strongest recommendation**

Spend disproportionately more development effort on payments, synchronization and reliability than on the initial customer-facing features.

If Rounds Black has a bug, you can disable Black.

If recommendations are inaccurate, you can temporarily disable recommendations.

If Smart Batch doesn't improve bartender efficiency, you can revert to individual orders.

**If a bar owner cannot trust that every sale is accurately recorded and every legitimate payment is accounted for, the business is finished.**

I would make financial reliability a permanent engineering principle, not simply a prelaunch testing requirement.

I have verified the major provider capabilities against public documentation, but I haven't audited your production repository or tested your merchant credentials. Actual access, provider-specific restrictions and physical POS behavior still need to be validated by Codex and an independent engineer before launch.