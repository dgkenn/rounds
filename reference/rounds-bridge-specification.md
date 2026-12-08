# ROUNDS BRIDGE — OPEN-SOURCE-FIRST UNIVERSAL POS INTEGRATION

## Mission

Build a proprietary, provider-independent POS integration engine for Rounds.

Our initial strategy is to maximize reuse of free, open-source and officially published development infrastructure, build direct integrations where authorized and commercially feasible, and introduce commercial middleware selectively as the business expands.

Do not make Rounds dependent on commercial integration middleware during initial development.

The architecture must nevertheless support adding Deliverect, Checkmate, Omnivore and other authorized middleware providers later without redesigning the core application.

The two highest-priority requirements are:

1. Financial integrity and merchant settlement.
2. Reliable, recoverable synchronization with existing POS systems.

## Phase 1 — Comprehensive repository research

Before implementing new infrastructure, conduct a systematic research audit of existing repositories, SDKs, specifications and reusable components.

Evaluate:

- https://github.com/NangoHQ/nango
- https://github.com/square/square-nodejs-sdk
- https://github.com/square/connect-api-specification
- https://github.com/square/web-payments-quickstart
- https://github.com/clover/remote-pay-cloud
- https://github.com/fivetran/community_connectors
- https://github.com/airbytehq/airbyte
- https://github.com/powersync-ja/powersync-js
- https://github.com/powersync-ja/agent-skills
- https://github.com/timgit/pg-boss
- https://github.com/temporalio/temporal
- https://github.com/dbos-inc/dbos-transact-ts
- https://github.com/graphile/worker
- https://github.com/juspay/hyperswitch
- https://github.com/statelyai/xstate
- https://github.com/OpenAPITools/openapi-generator
- https://github.com/openapi-ts/openapi-typescript
- https://github.com/Shopify/toxiproxy
- https://github.com/wiremock/wiremock
- https://github.com/dubzzz/fast-check
- https://github.com/grafana/k6

Search for additional relevant repositories rather than treating this list as exhaustive.

Inspect actual source code, documentation, licenses, maintenance activity, known vulnerabilities and compatibility.

Distinguish official SDKs, read-only data connectors, bidirectional POS adapters, payment-device integrations and generic synchronization libraries.

Do not assume that a public SDK grants production API access.

Produce a repository reuse matrix documenting:

- Existing capability.
- Relevant implementation files.
- Applicable license.
- Maintenance status.
- Security considerations.
- Estimated integration effort.
- Whether the repository can be reused directly or only as a reference.
- Missing functionality that Rounds must implement.

Prefer existing mature infrastructure over unnecessary custom implementations.

Avoid dependency bloat and overlapping infrastructure.

## Phase 2 — Universal schema research

Study publicly documented schemas from:

- Square.
- Clover.
- Toast.
- Lightspeed Restaurant.
- Apideck POS.
- Deliverect.
- Checkmate.
- Omnivore where available.

Develop a canonical Rounds domain model that accommodates the relevant differences between these systems.

Include:

- Merchants.
- Venues and locations.
- Revenue centers.
- Products.
- Variants.
- Modifiers.
- Catalog versions.
- Item availability.
- Tax rules.
- Order types.
- Line items.
- Checks and tabs.
- Payment tenders.
- Financial operations.
- Refunds.
- Fulfillment.
- Kitchen routing.
- Business dates.
- External identifiers.
- Synchronization events.

Use integer minor currency units.

Preserve original financial and catalog snapshots.

Explicitly model provider-specific extensions and unsupported features.

Do not silently discard information required for accurate accounting or fulfillment.

## Phase 3 — Rounds Bridge architecture

Implement Rounds Bridge as a distinct logical module.

Build:

- Canonical order model.
- POS adapter contract.
- Separate payment adapter contract.
- Provider capability registry.
- Merchant authentication layer.
- Catalog synchronization.
- Configurable mapping engine.
- Durable transactional outbox.
- Persistent job processing.
- Webhook ingestion.
- Reconciliation service.
- Operator exception console.
- Integration diagnostics.
- Venue onboarding wizard.
- Adapter certification system.

Ensure the core Rounds application never depends directly on provider-specific representations.

All integrations must use explicit adapter contracts.

Select technologies based on existing architecture and demonstrated requirements.

Prefer PostgreSQL and a simple durable job system initially unless additional complexity is justified.

## Phase 4 — POS integration factory

Create a reusable development tool for generating POS adapter scaffolding.

Where official OpenAPI specifications are available:

1. Retrieve and pin the specification.
2. Generate typed API clients.
3. Identify authentication requirements.
4. Generate request and response validators.
5. Generate provider capability declarations.
6. Scaffold canonical data transformations.
7. Generate representative mock API responses.
8. Generate adapter contract tests.
9. Generate integration documentation.
10. Identify operations requiring external credentials, commercial approval or physical testing.

Automatically detect breaking API schema changes.

Generated clients must not substitute for verified business semantics.

Review payment, refund, tax and fulfillment logic independently.

## Phase 5 — Native adapters

Implement Square first as the reference adapter.

Support appropriate merchant-connected payment processing, itemized orders, catalog mapping, verified payment association, refund handling and payout reconciliation.

Verify actual order visibility on merchant POS devices.

Implement Clover second, subject to authorized access.

Evaluate its native eCommerce payment APIs, order creation, external tender recording and physical device behavior.

Develop Toast adapter scaffolding using official documentation.

Do not claim production Toast integration without appropriate credentials and order-write authorization.

Develop additional native adapters according to actual customer demand and API accessibility.

Maintain a provider compatibility matrix.

Classify every capability independently as:

- Unsupported.
- Scaffolding only.
- Mock verified.
- Sandbox verified.
- Physical POS verified.
- Production pilot verified.

Do not classify an entire integration as complete merely because authentication or catalog import works.

## Phase 6 — Middleware compatibility

Design commercial middleware adapters implementing the same canonical contract.

Future candidates include:

- Deliverect.
- Checkmate.
- Omnivore.
- Other authorized providers.

No core application logic should change when switching between direct and middleware integration routes.

Maintain a single authoritative routing configuration per venue and operation.

Never automatically fail over an uncertain order submission to another provider without establishing whether the original submission succeeded.

Otherwise, a middleware failover could duplicate sales or kitchen tickets.

Enable middleware only after commercial terms, permissions, technical capabilities and certification are verified.

## Phase 7 — Offline-first operation

Evaluate PowerSync and related offline-first infrastructure.

Maintain durable local storage for confirmed bartender orders and pending fulfillment actions.

Maintain authoritative PostgreSQL records and a persistent backend synchronization queue.

Use at-least-once event delivery with idempotent business effects.

Preserve operations across:

- Network outages.
- Device restarts.
- Worker crashes.
- Server restarts.
- POS outages.
- Credential expiration.
- Middleware failures.

Never display an offline queued payment request as a confirmed payment.

Do not release unpaid orders for normal fulfillment.

Never permit conflicting offline ownership of the same order.

Previously confirmed and appropriately owned orders may continue in certified degraded modes.

When a POS is unavailable but payments remain operational, retain complete financial and order records and synchronize them when the POS recovers.

Reconcile uncertain external outcomes before replay.

## Phase 8 — Live integration repair

Build Rounds Bridge CLI and an operator console.

Support read-only inspection, diagnostic export, dry-run reconciliation, mapping suggestions, configuration validation and approved repair operations.

Commands should include equivalents of:

- bridge health
- bridge diagnose
- bridge inspect-queue
- bridge reconcile --dry-run
- bridge suggest-mappings
- bridge validate-config
- bridge export-diagnostics --redacted
- bridge propose-fix
- bridge validate-fix
- bridge approve-fix
- bridge replay-verified-operation

All production diagnostics must redact sensitive credentials and customer payment information.

Provide narrowly scoped permissions.

Codex must be able to diagnose problems from structured evidence without unrestricted database or payment access.

Implement configuration changes as versioned, validated, reversible operations.

Record complete audit history.

Historical transactions must retain their original configuration snapshots.

Require human authorization for financially consequential corrections.

For software defects, reproduce the issue using sanitized fixtures, add a regression test, implement a correction, run relevant tests and deploy a controlled adapter-specific hotfix with rollback.

Do not permit unrestricted production code modification during live service.

## Phase 9 — Self-healing integration engine

Classify failures into:

- Transient network error.
- Unknown external operation outcome.
- Rate limiting.
- Expired credentials.
- Revoked credentials.
- Invalid product mapping.
- Invalid modifier mapping.
- Tax mismatch.
- Price mismatch.
- Payment mismatch.
- Duplicate external order.
- Schema incompatibility.
- Unsupported operation.
- Permanent configuration error.

Automatically resolve only deterministic, safe cases.

Use bounded retries and exponential backoff.

Check external records before repeating uncertain operations.

Never change captured amounts, taxes, tips or refund values merely to satisfy a POS request.

Escalate unresolved financial discrepancies.

Do not mark an operation successful until the required downstream outcome is verified.

## Phase 10 — Automated integration laboratory

Create a reusable contract test suite for all native and middleware adapters.

Test:

- Merchant authentication.
- Location mapping.
- Catalog import.
- Product mapping.
- Modifiers.
- Taxes.
- Order creation.
- Payment recording.
- Physical POS visibility.
- Kitchen routing.
- Cancellation.
- Refunds.
- Duplicate requests.
- Lost acknowledgments.
- Out-of-order events.
- Credential expiration.
- Rate limiting.
- Prolonged outages.
- Device restart.
- Durable queue recovery.
- Reconciliation.
- Merchant settlement.

Use Toxiproxy or equivalent infrastructure for controlled network failures.

Use WireMock or equivalent infrastructure to simulate unexpected provider behavior.

Use property-based testing to generate randomized operation sequences.

Build a multi-venue virtual nightclub simulation.

Every financial integrity violation is release-blocking.

## Phase 11 — Merchant onboarding

Build an automated onboarding wizard.

An authorized merchant should be able to:

1. Select their POS.
2. Connect using approved authentication.
3. Select their location.
4. Import their existing catalog.
5. Review automated product classifications.
6. Confirm prices, taxes and modifiers.
7. Configure drink and food routing.
8. Configure supported payment methods.
9. Verify merchant settlement configuration.
10. Execute authorized test transactions.
11. Confirm actual POS and kitchen visibility.
12. Complete reconciliation checks.
13. Enable production service.

AI-generated product classifications and mapping suggestions require appropriate validation.

Do not automatically enable unverified financial settings.

Minimize venue-specific custom coding.

## Phase 12 — Financial and operational invariants

The following requirements are mandatory:

- No duplicate effective charge.
- No duplicate effective refund.
- No silently lost paid order.
- No conflicting authoritative bartender ownership.
- No unverified payment reported as captured.
- No unpaid order released for ordinary fulfillment.
- No silent loss of POS synchronization intent.
- No duplicate POS financial effect caused by replay.
- No duplicate kitchen ticket caused by competing routing paths.
- No unexplained ledger discrepancy.
- No unauthorized cross-venue access.
- No fabricated provider acknowledgment.
- No unsupported integration advertised as operational.

Reconcile payment, POS and merchant settlement records independently.

A POS synchronization acknowledgment does not prove that the customer paid.

A captured payment does not prove that the merchant received a bank deposit.

A successful HTTP response does not necessarily establish downstream POS receipt.

Model and verify these events separately.

## Phase 13 — Commercial expansion rules

Use native integrations first where access and reliability are sufficient.

Use middleware when:

- Native access is commercially restricted.
- Legacy POS complexity is excessive.
- Development and maintenance costs exceed middleware costs.
- A valuable venue would otherwise be inaccessible.

Maintain standalone compatibility as an explicitly limited fallback.

Standalone operation must use authorized merchant-connected payments and approved accounting procedures.

Do not present it as seamless POS integration.

## Phase 14 — Required development behavior

Inspect the existing Rounds repository and supplied HTML prototype before making changes.

Create a documented implementation plan.

Complete work in independently verifiable milestones.

Do not replace existing working architecture unnecessarily.

Never fabricate integration results.

Never weaken tests to obtain passing results.

If external credentials or approvals are unavailable, build and verify all feasible supporting infrastructure while clearly documenting the remaining blocker.

Maintain detailed implementation evidence.

Required deliverables include:

- OPEN_SOURCE_REUSE_MATRIX.md
- POS_PROVIDER_RESEARCH.md
- CANONICAL_SCHEMA.md
- BRIDGE_ARCHITECTURE.md
- ADAPTER_CONTRACT.md
- POS_CAPABILITY_MATRIX.md
- INTEGRATION_FACTORY.md
- OFFLINE_RECOVERY.md
- LIVE_REPAIR_RUNBOOK.md
- RECONCILIATION.md
- FINANCIAL_INVARIANTS.md
- CERTIFICATION_TESTS.md
- MIDDLEWARE_EXPANSION_PLAN.md
- PROJECT_STATUS.md

The ultimate goal is to make POS integration a repeatable, testable engineering process instead of a bespoke project for every restaurant.

Rounds should own its integration architecture while retaining the ability to leverage any authorized provider, open-source component or commercial middleware necessary to achieve broad coverage.