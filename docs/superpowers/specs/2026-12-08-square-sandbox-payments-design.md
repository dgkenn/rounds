# Phase 1: Square sandbox payments — design

**Status:** draft for owner approval, 2026-12-08. **Roadmap:** [LAUNCH_ROADMAP.md](../../LAUNCH_ROADMAP.md), Phase 1.

## Why

The pilot takes real cards through the bar's own Square account. Before any real money moves, the whole order flow has to run against Square's sandbox, using the same rules the simulator already proves:
- hold the card at checkout;
- charge it only when the bartender claims the order;
- never hand over a drink before the charge is independently confirmed;
- treat an unknown result as blocked, and resolve it by looking the payment up by its saved id. Re-send the original request with the same key only when no id was ever received (see below).

## What sandbox already proved (2026-12-08)

`npm run square:smoke` against the sandbox test merchant:
- authorize, then capture;
- the same idempotency key returns the same payment and the same refund;
- the payment is linked to its Square order;
- a $1.20 refund ended COMPLETED. It was PENDING at first, so refunds must be followed to a final state.

Probe bug, fixed 2026-12-08: a re-run expected the original $1.00 order total, but Square had since added the $0.20 tip ($1.20, with `total_tip_money` 20). The check now compares the total minus the tip (`sandboxProbeOrderMatches`, unit-tested), and a resumed run looks recorded operations up by id.

**Square replay behaviour (seen 2026-12-08), which this design must handle:** re-sending CreatePayment with the original key *after the payment was captured* does not return the payment. It fails with 400 `BAD_REQUEST`: "Payment <id> is in state COMPLETED, which is invalid for the requested operation". So a same-key replay is safe (no second charge) but does not always answer. Consequences:
- Save the payment id the moment Square returns it, and reconcile by `GET /v2/payments/{id}`.
- If the create response was lost and no id was saved, replay with the same key. While the payment is still APPROVED, Square returns it. If the replay gets a 400 naming a payment in another state, the order stays blocked as "unknown" for staff to reconcile in the Square dashboard. Do not parse the id out of the error text.
- Add a contract test: create, capture, then replay the create with the same key, and expect a classified rejection, not a crash or a second payment.

## Goals

- **Payment provider setting:** `ROUNDS_PAYMENTS=simulator|square_sandbox`, default `simulator`. Sandbox mode requires all four `SQUARE_SANDBOX_*` values and a verified location at start-up. Any other value, or any production host, refuses to start.
- **Guest checkout:** Square's Web Payments SDK card form, plus Apple Pay and Google Pay where the device offers them. Only a single-use token reaches Rounds; no raw card entry.
- **Same lifecycle as the simulator:**
  - authorize: `autocomplete=false`, with `delay_action=CANCEL` and `delay_duration` set to the app's existing authorization window;
  - capture at claim;
  - cancel on cancel;
  - full and partial refunds, followed from PENDING to a final state.
- **Independent confirmation:** after every command, Rounds reads the payment or refund back from Square and checks its id, location, order reference, amount and currency before changing order state. A timeout or 5xx becomes the existing "outcome unknown", and the recovery worker retries the same operation with the same key.
- **Labels:** the app and the receipt say "Square sandbox — test cards only". The simulator label stays as it is.
- **Pilot fees are zero.** Owner decision 2 suspends the guest fee. Fees move from the hard-coded constants into the venue's pricing settings. The demo venue keeps today's 49¢ and 25¢, so existing tests keep their assertions; the pilot venue sets both to 0.

## Non-goals (this phase)

- Live payments, the bar's real Square account, and connecting the bar's account to Rounds (OAuth). Those come at pilot time.
- Webhooks. They need a public HTTPS address, so they move to Phase 2 with hosting. Until then Rounds reads results back from Square, which the recovery worker already does.
- Payout matching. The sandbox has no real payouts, so it is verified on the first live night.
- Collecting a Rounds fee from the bar (`app_fee_money`). It needs the OAuth connection and a business decision.

## Approaches considered

1. **Async payment port inside the service (chosen).** `RoundsService` gets a provider with `execute(key, kind, params)` and `lookup(key, params)`, both async. The simulator is wrapped to match, and Square implements the same interface. `#processPayment` already works in three steps: a transaction claims the operation, the provider is called, and a second transaction applies the result. Only the middle step becomes `await`, plus an in-flight lease so the recovery worker cannot call Square twice at once for one key. Checkout, claim, refund and cancel become async route handlers. The guest gets an answer in one request.
2. **Separate payment worker writing to an evidence table.** The service stays synchronous, and every payment is queued, then resolved by a worker. The service changes less, but every checkout briefly shows "outcome unknown" and the guest screen must poll. That looks worse and blurs the meaning of "unknown".
3. **Square only, no simulator.** Rejected: rehearsals, CI and the fault switches (fail next capture, POS outage) rely on the simulator.

## Tests

- **Shared provider contract suite:** the simulator and Square run the same cases. Square runs them through a fake `fetch` that replays recorded sandbox responses:
  - authorize, capture, cancel, full and partial refund;
  - a refund held at PENDING;
  - a decline;
  - a 5xx, a timeout and a lost response, each ending "unknown" and resolving on retry with the same key;
  - a read-back mismatch (wrong amount or location), which blocks the order.
- **Domain tests:** the existing financial and concurrency invariants run against both providers. A new test proves the in-flight lease: two overlapping attempts on one key make one provider call.
- **Opt-in sandbox suite** (`npm run test:sandbox`, never part of `npm test`): runs against the real sandbox with Square's published test tokens, for example `cnon:card-nonce-ok`, a declined card, and a card that fails at capture. It covers the refund decline on a held round, which is untested today.
- **Opt-in browser test:** checkout through the real sandbox card form with Square's published test card, on localhost only.
- **Exit gate:** the sandbox suite passes on 3 runs, then an independent review of the payment code.

## Left to the builder

- Exact module names. Suggested: `src/payments/provider.mjs`, `src/payments/square-provider.mjs`, and `src/payments/simulator-provider.mjs`, a wrapper around the existing simulator.
- How the card form fits the existing checkout dialog. It must be inside the review step, not a new screen.
- The Content-Security-Policy additions for Square's SDK script and frames: sandbox domains only.
- Whether the guest is asked for buyer verification (`verifyBuyer`); follow Square's US guidance.
