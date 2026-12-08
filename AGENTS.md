# Rounds engineering rules

The user supplied `reference/rounds-v4.html` and `reference/master-specification.md` as product references. Preserve their useful workflows; do not treat claims in those documents as verified integration evidence.

- Use integer cents for money, immutable price snapshots, persistent operation keys, a transactional event journal/outbox, and explicit independent payment, ownership, fulfillment, POS, and settlement states.
- Never release an order until capture is independently confirmed. Unknown outcomes stay visible and blocked. A retry must reuse the original operation and parameters.
- Enforce venue and customer boundaries on the server. Ownership changes require a version/fencing check. Customer confirmation never charges.
- Test financial and concurrency invariants before critical workflows. Run actual tests; record limitations. Do not change an assertion just to make a test pass.
- The first milestone is a local development app using persistent provider simulators. Label it clearly. Live payments and externally reachable demo authentication are disabled.
- No production deployment, real financial action, or integration certification is authorized by the source specification alone.
- Do not log secrets or card data. No raw card entry is implemented here.
- Keep experimental Black, food routing, and offline handoff disabled until their contracts are verified.
- User requested economical delegation and an independent Astra review of the final implementation. Agents must respect assigned file ownership; coordinate interface changes with the root agent.

Commands: `npm install`, `npm start`, `npm test`. Node 24.18+ is required for the local SQLite implementation.
