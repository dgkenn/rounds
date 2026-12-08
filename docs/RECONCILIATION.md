# Reconciliation

Reconciliation is evidence gathering and exception handling; it must not auto-hide mismatches. Current implementation contract compares app database with an independent local provider simulator. This is not Square, bank, POS, payout or settlement reconciliation.

## Local checks

For every operation compare immutable key, kind, order, venue, params and simulator result against app operation state; compare payment ID/state/amount/currency/refunded totals; compare ledger postings to confirmed effects; compare POS outbox revision/external ID to simulator sale/refund/handoff; list unknown, blocked and missing counterpart records. Recover only by querying/replaying the same operation key. Preserve discrepancy and audit entry.

Dashboard must distinguish captured amount, refunded amount, pending POS count, uncertain payments and ledger balance. `ledgerBalance = 0` demonstrates internal postings balance; `settlement.state = unverified` means no provider payout or bank evidence.

## Future provider reconciliation

For a certified provider, ingest payments, orders, refunds, disputes, balance movements, payout records/entries and webhooks. Persist source IDs, fetch timestamps, business date/time zone and pagination cursor. Deduplicate provider events, handle late/out-of-order updates, compare gross/tax/tip/fees/refunds/net payout and map every item/location. Classify match, timing difference, missing, duplicate, amount mismatch, mapping issue, reversal/dispute and unexplained. Merchant manager resolves with compensating entries and evidence; never silently rewrite prior ledger.

No provider payout API is currently called; no assertion that restaurant received money is supported.
