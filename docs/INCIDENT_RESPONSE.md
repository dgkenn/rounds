# Incident response

This local rehearsal guidance preserves evidence. It is not a production incident policy.

## Suspected duplicate charge, missing order, or uncertain payment

1. Pause new digital intake; keep conventional POS available.
2. Do not retry with a new payment key, charge again, or mark uncertain as failed.
3. Preserve application DB, independent simulator DB, logs and relevant order/operation IDs. Restrict access; do not copy secrets or card data into incident notes.
4. Run manager reconciliation; compare original operation key, payment ID, amount/currency, order, ledger and POS outbox/effect. Record findings and unresolved mismatch.
5. Do not serve if payment is unverified; do not refund merely to force state alignment. Escalate to authorized financial owner/provider as appropriate.
6. Resume only after explicit resolution and evidence. Use compensating entries; preserve original records.

## POS backlog, wrong itemization or duplicate ticket

Pause affected routing/intake; avoid manually re-entering an order until lookup establishes whether POS already accepted it. Preserve outbox revisions and provider evidence. If kitchen routing is involved, coordinate with venue manager to avoid duplicate production. Use conventional flow for new demand. Record mapping correction and replay test before resuming.

## Security/privacy event

Stop exposure by restricting loopback process and local files; revoke any exposed credential with provider; preserve sanitized logs and timestamps; notify authorized account/security contact. Do not send credentials, tokens, payment details or guest lists through chat/issues. Current app is not designed for public deployment; if reachable from LAN/internet, shut it down and treat as configuration incident.

## Reporting and closure

Record timeline (UTC and venue local time), venue/order/operation identifiers, impact, verified versus unknown amounts, actions, evidence, owner and follow-up. Keep financial discrepancy open until independently supported. Review root cause and add regression test before resuming affected path. Production contact tree, legal notifications, customer communication and provider dispute handling must be defined before pilot.
