# Credentials: acquiring, moving and pasting API keys (Claude in Chrome + CLI)

## Standing authorization

The user has authorized you to do the credential chores of this workflow for **their own accounts**: create API keys and tokens, copy them, paste them into GitHub secrets, Claude cloud environment network secrets, and the app's config, and keep a record of where each one lives. Services include App Store Connect / Apple Developer, GitHub, Expo, Sentry, Polar, and other developer services this project uses. You don't need to re-confirm each key. Just do it and report what you created and where you put it.

Still confirm before:
- creating a key with **more power than the task needs** (the App Store Connect key for this workflow is Admin by design; that's expected);
- **revoking or deleting** an existing key, certificate or profile;
- anything that **costs money** or **accepts legal terms** (Apple agreements, paid plans).

These stay with the user. Don't attempt them; hand them back in one short message:
- **Account passwords and 2FA codes.** If the page asks for a password and a password-request card or password-manager tool is in your tools, use it; the user types into a card you never see. Otherwise ask the user to sign in in that tab, then continue.
- **Apple Account Holder actions:** the first-time "Request Access" for the App Store Connect API, and agreement acceptance.

## Before the first credential task (once)

- Claude in Chrome runs in the user's real Chrome **on their computer**. That Chrome must be open with the extension connected. If the `mcp__claude-in-chrome__*` tools are missing or not responding, say so; don't hunt for workarounds.
- Ask the user to allow these sites in Claude in Chrome so you aren't stopped mid-flow: `appstoreconnect.apple.com`, `developer.apple.com`, `account.apple.com` / `idmsa.apple.com` (Apple sign-in), `github.com`, `claude.ai`, plus any service the app uses (`expo.dev`, `sentry.io`, …).
- Ask them to sign in once to each in that Chrome profile.

## Handling secret values

Every value you read (in a screenshot, page text, `read_page` output or a command's output) is stored in the conversation history. That's acceptable for the user's own developer keys, but keep the footprint small. In order of preference:

1. **Values that never display.** Apple's `.p8` key is a file download. Move it with a command so its contents never print:
   `gh secret set ASC_PRIVATE_KEY < "$HOME/Downloads/AuthKey_<KEYID>.p8"` (on Windows Git Bash the Downloads folder is `/c/Users/<user>/Downloads`), then delete the download once the secret is set and the user has a copy in their password manager if they want one.
2. **Values you generate.** Pipe them straight to the destination:
   `openssl rand -base64 32 | tr -d '\n' | gh secret set SIGNING_PASSPHRASE`. If 1Password's CLI is set up, save a copy there instead of printing it.
3. **Values a site shows once** (GitHub personal access tokens, Sentry auth tokens, most "create token" pages): click the site's **Copy** button, switch to the destination tab, click the field, paste with the key shortcut (`ctrl+v`, or `cmd+v` on a Mac), and submit. Avoid extra screenshots or `read_page` calls while the value is on screen. One screenshot to confirm the page state is fine.

In every case:
- Never repeat a value in chat messages, commit messages, files in the repo, code, logs or PR text. Identifiers like the Key ID, Issuer ID, Team ID and bundle IDs aren't secrets; write those down freely.
- Prefer the narrowest scope and an expiry date when the site offers one (fine-grained GitHub tokens limited to one repo, Sentry tokens with only the scopes needed).
- After placing a secret, verify by **name**, not value: `gh api repos/{owner}/{repo}/actions/secrets --jq '.secrets[].name'`, or check the Secrets page lists it.
- Add a line to the repo's `CLAUDE.md` under "Credentials": what the secret is for, where it lives (GitHub secret name, vault item), non-secret identifiers, created date and expiry. Never include the value.

If a value does leak (pasted into chat, committed, printed in CI logs): tell the user plainly, revoke and recreate the key, update the destination, and note it in `CLAUDE.md`. Removing a commit from history doesn't un-leak a key; rotation does.

## Where secrets go

| Destination | How | Notes |
|---|---|---|
| GitHub Actions secret (used by CI) | Local session: `gh secret set NAME` reading from stdin or a file. Any session: Chrome → repo → **Settings → Secrets and variables → Actions → New repository secret** → name → paste → **Add secret** | In cloud sessions, the GitHub proxy may not allow `gh secret set`; use Chrome. |
| Claude cloud environment network secret (API calls from cloud sessions) | Chrome → claude.ai/code → environment → **Network secrets → Add secret**: host(s), header name, prefix, value | The key stays outside the session VM and is attached to matching requests. Never use environment variables for secrets (readable by anyone using the environment). |
| Local development (`.env`) | Only in gitignored files, ideally as `op://` references resolved by `op run` | Check `git check-ignore .env` before writing. |
| The app bundle | Don't. Anything in the app is public. | Client keys meant to be public (e.g. a Sentry DSN) are fine. |

## Playbooks

### App Store Connect API key (for `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_PRIVATE_KEY`)
1. Chrome → `appstoreconnect.apple.com` → **Users and Access → Integrations → App Store Connect API**. If the page offers **Request Access**, that's the Account Holder's one-time approval; hand it to the user.
2. **Team Keys → + (Generate API Key)** → Name `github-ci` → Access **Admin** → Generate.
3. Note the **Issuer ID** (top of the page) and the new key's **Key ID** (not secrets). Set them:
   `gh secret set ASC_ISSUER_ID --body "<issuer>"`, `gh secret set ASC_KEY_ID --body "<keyid>"`, or use the Chrome form.
4. **Download** the key (Apple allows one download). Then move the file with the command in "Values that never display" above. Without a local terminal: open the downloaded file in a Chrome tab (`file:///…/AuthKey_<KEYID>.p8`), press `ctrl+a` and `ctrl+c` without screenshotting that tab, then paste it into the GitHub secret form for `ASC_PRIVATE_KEY`.
5. Generate `SIGNING_PASSPHRASE` with the pipe in "Values you generate", or with Chrome by typing a long random string you create into the secret form.
6. Verify secret names, record the identifiers in `CLAUDE.md`, then `tools/ci.sh asc provision`.

### GitHub fine-grained token (only if a tool really needs one)
Chrome → github.com → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token** → limit it to the one repository and the minimum permissions → set an expiry → Generate → Copy → paste into the destination.

### Other services (Sentry, Expo, Polar, …)
Same pattern: find the service's token page, choose the narrowest scope, Copy, paste into the destination, verify by name, record in `CLAUDE.md`. If the service has a Claude connector (e.g. Sentry, Expo), prefer connecting it in the Claude app over creating a token, since the connector handles auth without a key.
