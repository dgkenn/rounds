# Developing Rounds with Claude Code: research summary

Researched 2026-12-09. The workflow that comes out of it is the project skill [`.claude/skills/rounds-dev/SKILL.md`](../.claude/skills/rounds-dev/SKILL.md). AGENTS.md still governs; nothing here relaxes it.

## What the official guidance says

1. **Give Claude a check that returns pass or fail.** Tests, a build's exit code, or a browser screenshot next to the reference. Ask for evidence (the command and its output, or the screenshot), not "all tests pass". The `/verify` command and a fresh reviewer (`/code-review` or a reviewer subagent) catch what tests miss. ([best practices](https://code.claude.com/docs/en/best-practices))
2. **CLAUDE.md / AGENTS.md stays short.** It is loaded every session, so keep only what Claude can't work out from the code: exact commands, misleading spots, decisions that aren't in the repo, and anything corrected twice. Aim for under ~200 lines. Don't describe the file layout; Claude reads the repo. ([best practices](https://code.claude.com/docs/en/best-practices), [memory](https://code.claude.com/docs/en/memory))
3. **Team procedures go in skills.** A skill is `.claude/skills/<name>/SKILL.md` with YAML frontmatter. Only its `description` sits in context until the skill is used, so a long procedure costs nothing on unrelated work. The description should front-load the use case and trigger phrases (the listing truncates at 1,536 characters). Keep `SKILL.md` under 500 lines and link supporting files (reference docs, scripts) so they load only when needed. Use `disable-model-invocation: true` for skills with side effects that only a person should start. ([skills](https://code.claude.com/docs/en/skills))
4. **Rules with no exceptions belong in hooks or permission rules, not prose.** A `Stop` hook that exits 2 sends Claude back to work until a check passes. `PostToolUse` can run a formatter or tests after edits. If you keep adding emphasis to a line that Claude misses, it belongs in a hook. ([best practices](https://code.claude.com/docs/en/best-practices), [hooks guide](https://code.claude.com/docs/en/hooks-guide))
5. **Subagents are for parallel work, noisy output and independent review.** They do not give a smarter answer, and they cost tokens. A read-only reviewer (`tools: Read, Grep, Glob`) that checks the diff against the spec and skips style is the recommended pattern. ([best practices](https://code.claude.com/docs/en/best-practices), [subagents](https://code.claude.com/docs/en/sub-agents))
6. **Plan before risky changes, steer early, clear between tasks.** Explore, plan, implement, then commit. Use plan mode or a written spec for multi-file or high-risk work. Press `Esc` when Claude drifts. After two failed corrections, `/clear` and write a better prompt. Use worktrees (`claude -w`) for parallel sessions. ([best practices](https://code.claude.com/docs/en/best-practices), [Anthropic engineering post](https://www.anthropic.com/engineering/claude-code-best-practices))
7. **Drop old habits.** ALL-CAPS emphasis, "think harder", "keep going until done" and describing the architecture in CLAUDE.md are no longer needed with current models. ([best practices, "What you can stop doing"](https://code.claude.com/docs/en/best-practices))

## What practitioners building web apps report

- **Let the agent see the page.** Builders report that having Claude run the server and inspect headless-browser screenshots itself improves HTML/CSS much more than uploading screenshots by hand. The common loop is: change, screenshot, compare with the reference, fix, screenshot again. Capture several widths (phone and desktop). ([daily.dev: 275 commits](https://daily.dev/posts/updating-a-side-project-with-ai-in-275-commits-esedmwnfc), [Rotbart: round-trip screenshot testing](https://medium.com/@rotbart/giving-claude-code-eyes-round-trip-screenshot-testing-ce52f7dcc563), [qaskills: screenshot verification](https://qaskills.sh/blog/claude-code-screenshot-frontend-verification-mcp))
- **Screenshots are a floor, not a design review.** They catch broken rendering and overflow, not taste. Pair them with written design rules. ([qaskills](https://qaskills.sh/blog/claude-code-screenshot-frontend-verification-mcp), [Argos: Playwright MCP and visual testing](https://argos-ci.com/blog/playwright-mcp-visual-testing))
- **Give design a concrete reference.** "Make it look nice" gives inconsistent results. Name the direction, tokens and anti-patterns first. Anthropic's `frontend-design` skill targets the generic "AI look" (overused fonts, purple gradients) and recommends pairing a distinctive display face with a refined body face. ([DEV: before letting Claude touch design](https://dev.to/kent-tokyo/what-i-do-before-letting-claude-code-touch-web-app-design-53n0), [Anthropic: improving frontend design through skills](https://claude.com/resources/articles/improving-frontend-design-through-skills))
- **Turn observed browser failures into tests.** A May 2026 study of test-driven web-app generation found the browser breaks the usual feedback loop unless failures are captured as tests. ([arXiv 2605.17242](https://arxiv.org/abs/2605.17242))
- **Small commits and visual diffs in CI** keep AI-driven changes reviewable. ([Shipyard: visual diffs with Claude, Playwright and GitHub Actions](https://shipyard.build/blog/visual-diffs-with-claude-playwright-github-actions/))

Third-party posts are practitioner reports, not verified claims. Rounds already had most of these practices; the skill writes them down in one place.

## How Rounds applies this

| Practice | In Rounds |
| --- | --- |
| A pass/fail check | `npm test` (node:test, fast-check properties), Playwright specs in `test/browser/`, mutation checks recorded in PROJECT_STATUS |
| Test-first where it matters | Money, concurrency, ownership and venue boundaries get a failing test first (AGENTS.md) |
| Agent sees the page | `.claude/skills/rounds-dev/scripts/screenshot.mjs`: 390 px and 1280 px, fails on overflow or page errors |
| Design reference | Tokens in `public/styles.css`; rules in `docs/AESTHETICS_STRATEGY.md` (direction B, Last call) |
| Short always-loaded rules | `AGENTS.md`; the procedure lives in the skill and its `reference/checklists.md` |
| Independent review | Fresh reviewer for money/auth diffs; Astra review of final implementations |
| Deploy check | `.claude/skills/rounds-dev/scripts/wait-for-deploy.sh` compares live front-end hashes with HEAD, then read-only live checks |

## Not adopted yet (options)

- A `Stop` hook running `npm test` would enforce green tests every turn. The suite takes about a minute and the browser suite needs a container-specific Chromium path, so the skill only asks for it. Revisit if turns end with failing tests.
- Native app: the app is a PWA. Keeping rules on the server and the UI thin leaves room for a native shell later; nothing native-specific was researched in depth.
