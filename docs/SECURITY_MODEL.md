# Security model

**Scope:** single-user-machine demo protections only. Not reviewed for internet hosting or production payments.

## Current controls

- `server.mjs` refuses production mode, binds loopback, checks Host/origin/fetch-site, restricts methods/static routes, limits JSON body and API rate; CSP and no-store/security headers are set.
- Demo session tokens are random, stored hashed with expiry in SQLite. Customer identity is generated server-side; roles are customer/bartender/manager. Domain methods must enforce tenant, ownership and role checks.
- QR payload is an opaque claim token; endpoint returns it only to owning customer while authorization valid; staff must explicitly claim. Do not log token or return it to staff.
- SQLite statements are parameterized; snapshots/events/ledger/outbox are protected from mutation by triggers.
- Square scaffold is sandbox-host-only, forbids redirect, validates location/merchant/payment identity and amount, sanitizes network errors, and has signature verification helper. It is not production auth or integration.

## Limits and requirements before hosting

Local role selection is not identity verification; anyone with local access can create demo roles. No CSRF/session rotation beyond same-origin checks, managed identity, tenant provisioning, secrets manager, encryption-at-rest policy, device revocation, production audit monitoring, dependency review, external security test or PCI scope assessment is evidenced. Do not expose app to LAN or internet.

Before real processing: least-privilege provider OAuth grants, secret rotation, TLS, managed identity and MFA for staff/managers, tenant boundary tests, rate limits/abuse controls, privacy retention and deletion, secure backup, incident logging without PII/payment secrets, threat model, OWASP review, PCI assessment, alcohol/tip/fee/privacy legal review, and independent security review. Never store PAN/CVV. Tokenization does not remove all PCI obligations.

Eligibility boolean in demo is not age verification or evidence of lawful service; implement approved operational controls before venue use.
