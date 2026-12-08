# Payment state machine

**Local simulator model, not a provider certification.** Payment and fulfillment state are stored separately. `src/domain.mjs` is planned per the implementation contract; inspect its implementation before treating this document as current code behavior.

## States and safe transitions

```text
not_started → authorization_pending → authorization_confirmed
                                  ↘ authorization_outcome_unknown → reconcile
                                  ↘ authorization_failed
authorization_confirmed → capture_pending → capture_confirmed
                                          ↘ capture_outcome_unknown → reconcile
                                          ↘ capture_failed
authorization_confirmed → void_pending → voided | void_outcome_unknown → reconcile
capture_confirmed → refund_pending → partially_refunded | fully_refunded
                                  ↘ refund_outcome_unknown → reconcile
capture_confirmed → disputed / reversed (future provider events)
```

The shared API contract uses names such as `authorization_confirmed`, `capture_outcome_unknown`, `capture_failed`, `voided`, `partially_refunded`, and `fully_refunded`; align exact names with implemented domain. `APPROVED` is authorization, never capture. A timeout/5xx or lost response is unknown, not declined. No new operation key is generated to retry the same logical operation.

## Operation rules

- Snapshot exact item prices, tax, tip, fees, currency and total in cents at checkout.
- Persist unique key and immutable parameters before calling provider. Authorization, capture, void and each refund have distinct operation identities. Retry identical parameters/key; if provider idempotency window expires while unknown, reconcile/escalate.
- Capture only after explicit authenticated staff claim and service eligibility. Ownership/cancellation/capture race has a single transactional winner.
- Release no drink for authorization-only, failed, expired or unknown capture. Unknown capture blocks preparation until provider/simulator lookup resolves it.
- On confirmed capture, create balanced immutable ledger entries and POS intent. Capture does not establish payout/settlement.
- Void eligible unclaimed authorization; cancellation after capture is a refund path, never a local status flip.
- Reserve pending refund amount. Sum of confirmed plus pending refunds cannot exceed captured refundable balance. Refund freezes fulfillment. Partial item allocation is deferred.
- Provider events, if added, must be signature-validated, deduplicated and applied in monotonic/reconciled order.

## Simulator evidence

Simulator is isolated in `provider.sqlite` and supports idempotent effects plus `lose_response` and `unavailable` injection. Existing domain tests cover authorization/capture/void/refund ambiguity and restart recovery. This proves local code paths only. Square scaffold tests use mocked fetch fixtures and do not call Square.
