# Financial invariants

These are release-blocking design rules. Local tests establish only cases actually exercised; no real funds or settlement are tested.

1. Authoritative money is integer minor units; reject unsafe, negative or malformed amounts. Currency is explicit (demo currently USD).
2. Checkout stores immutable price/tax/tip/fee snapshot and disclosed total. Client price fields never set amount.
3. Every consequential authorization/capture/void/refund has a persistent immutable request, stable idempotency identity and unique logical operation constraint. Same key plus changed payload rejects.
4. Unknown provider outcome is not failure. Reconcile the original operation before retrying or enabling fulfillment.
5. A single intended order charge cannot produce duplicate effective capture; every confirmed capture has exactly one immutable balanced ledger operation.
6. No unpaid, expired, failed or unknown-payment order can be prepared/served. Captured does not mean settled.
7. No duplicate effective refund; confirmed plus reserved refund amount cannot exceed captured refundable amount. Refund posts a compensating immutable ledger operation; never edit history.
8. Ledger balances by operation, but zero balance is not proof provider payout reached venue bank.
9. POS effects are idempotent and downstream of verified financial state. Replay cannot duplicate sale/refund. POS error cannot erase order/payment record.
10. Tenant/customer scoping, ownership and authorization apply to financial reads and writes.
11. Gratuity remains separate from platform fees and venue proceeds; distribution/processing rules require merchant agreement.
12. A discrepancy is visible and unresolved; never create balancing evidence to make a dashboard green.

Before live payments, independently review fee/tax/refund treatment, provider liability/merchant settlement, tips, disputes, rounding and jurisdiction-specific obligations.
