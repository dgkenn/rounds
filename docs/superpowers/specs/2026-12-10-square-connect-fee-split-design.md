# Each bar's own Square account, Rounds' fee split out (2026-12-10)

Status: approved by the user on 2026-12-10 ("the fee goes to mine and the rest of the payment goes to the bar"; "make sure the bar
isn't getting charged"; "no need to show the rounds fee to the manager"; "we can pass through these [online card rate] costs to the bar").

## What

- A bar's manager connects the bar's own Square account to Rounds once (Square OAuth, code flow). Guests' payments are then made
  on the bar's Square account and location, so the bar is the merchant of record and Square pays the bar directly.
- Each payment carries `app_fee_money`: Square deposits it in the Square account that owns the Rounds application (the user's).
- The guest still sees one "Rounds service fee" line of 99¢. Rounds collects **94¢** of it as the application fee. The other 5¢
  stays with the bar to cover Square's processing on the fee (Square takes processing from the whole payment before the split;
  5% of 99¢ covers domestic and international card rates). So the bar never pays anything because of Rounds' fee.
- The bar pays Square's normal online card rate on its own share (user decision: passed through).
- Managers are not shown the Rounds fee anywhere (user decision).

## Money rules

| Event | Application fee |
|---|---|
| Round or tab hold authorized | `appFee = min(99 - 5, floor(total × 60%))` (Square's limit below $5 is 60%) |
| Tab closed below its hold | the hold's amount is lowered and the fee recomputed for the captured total, in one UpdatePayment, before CompletePayment |
| Refund that leaves the order fully refunded | Rounds returns its fee: `min(appFee, refund)` comes from the Rounds account |
| Partial refund (a drink) | the bar refunds it; Rounds keeps the fee |
| Chargeback lost | Square lets Rounds keep its fee; the owner repays the bar by hand (the alert says so). Never shown to managers |

The fee is decided by the server and stored in the operation's parameters, so a retry sends exactly the same fee.

## Connection

- `square_connections` (in the Square journal database, which Litestream replicates): venue, merchant, chosen location, the
  locations offered, access and refresh tokens **encrypted with AES-256-GCM** (key `ROUNDS_TOKEN_KEY`; the venue and field name
  are bound as associated data, so a token cannot be moved to another venue), expiry, state (`connected`/`revoked`), times, last error.
- Start (`POST /api/square/connect`, managers of that venue only): a random 32-byte state, stored hashed, single use, 10 minutes,
  bound to the venue and the signed-in manager. Scopes: `PAYMENTS_WRITE PAYMENTS_READ PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS
  CUSTOMERS_WRITE CUSTOMERS_READ MERCHANT_PROFILE_READ`; `session=false` in production.
- Callback (`GET /api/square/oauth/callback`): state checked and spent before the code is exchanged; tokens stored; locations
  read (active, USD, card processing); Apple Pay registered for the domain with the bar's token (best effort, status shown).
- Changing to a different Square account or location, or disconnecting, is refused while the bar has money in flight (holds,
  open tabs, unknown or pending operations, unsettled refunds): those must finish on the account that started them.
- Tokens refresh every 7 days (Square's advice); a failed refresh keeps the old token (valid 30 days) and is reported.
- `oauth.authorization.revoked` webhook: the bar's connection is marked revoked at once; new payments are refused; anything in
  flight stays unknown and blocked (visible) until the bar reconnects.
- A bar that is not connected cannot take card payments: the guest is told the bar hasn't finished setting up payments. There is
  no fallback to any other account.

## Settings

- Live: `ROUNDS_LIVE_PAYMENTS=on`, `SQUARE_APPLICATION_ID`, `SQUARE_APPLICATION_SECRET`, `SQUARE_WEBHOOK_SIGNATURE_KEY`,
  `ROUNDS_TOKEN_KEY`, plus the public host, owner sign-in and replicated storage (unchanged). `SQUARE_ACCESS_TOKEN` and
  `SQUARE_LOCATION_ID` are refused in live mode: money only ever goes to a connected bar.
- Sandbox: `SQUARE_SANDBOX_APPLICATION_SECRET` (+ application ID and `ROUNDS_TOKEN_KEY`) turns the same flow on against the sandbox;
  without it the sandbox keeps its single test account.

## Tests (first)

Fee on authorize/capture/refund and its 60% cap; tab capture lowers amount and fee together; retry sends the same fee; each
venue's payments use only its own token and location; unconnected bar refused before anything reaches Square; tokens never stored
in plain text and not usable under another venue; state single-use, expiring, bound to venue and manager; non-managers refused;
disconnect/switch refused with money in flight; revoke webhook blocks new payments; refresh after 7 days; live settings refuse
a direct access token.
