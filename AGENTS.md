# Rounds engineering rules

The user supplied `reference/rounds-v4.html` and `reference/master-specification.md` as product references. Preserve their useful workflows; do not treat claims in those documents as verified integration evidence.

- Use integer cents for money, immutable price snapshots, persistent operation keys, a transactional event journal/outbox, and explicit independent payment, ownership, fulfillment, POS, and settlement states.
- Never release an order until capture is independently confirmed. Unknown outcomes stay visible and blocked. A retry must reuse the original operation and parameters.
- One approved exception (user, 2026-12-10): bar tabs. A tab's drinks are handed over before capture, but only while the whole tab, at a 25% tip, fits inside a confirmed hold; closing captures the tab total from that hold. The guest never charges themselves. See `docs/superpowers/specs/2026-12-10-bar-tabs-design.md`.
- Enforce venue and customer boundaries on the server. Ownership changes require a version/fencing check. Customer confirmation never charges.
- Test financial and concurrency invariants before critical workflows. Run actual tests; record limitations. Do not change an assertion just to make a test pass.
- The first milestone is a local development app using persistent provider simulators. Label it clearly. Live payments are off by default. The user approved building live Square support on 2026-12-10: it starts only with `ROUNDS_LIVE_PAYMENTS=on`, production Square credentials, a webhook signature key, replicated storage and the owner sign-in on a public host, and only the user sets those. Never set or use production credentials yourself. The only no-account access on a hosted server is demo mode (`ROUNDS_DEMO=on`, requested by the user on 2026-12-10). It must stay a separate world: its own databases, wiped at start, simulated payments and Toast, and its own sessions. It must never reach accounts, staff, real orders or Square.
- No production deployment, real financial action, or integration certification is authorized by the source specification alone.
- Do not log secrets or card data. No raw card entry is implemented here.
- Keep experimental Black, food routing, and offline handoff disabled until their contracts are verified.
- User requested economical delegation and an independent Astra review of the final implementation. Agents must respect assigned file ownership; coordinate interface changes with the root agent.

Commands: `npm install`, `npm start`, `npm test`. Node 24.18+ is required for the local SQLite implementation.
