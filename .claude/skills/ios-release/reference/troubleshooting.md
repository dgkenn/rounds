# iPhone build failures, by stage

Read the annotations with `scripts/ios-build-status.sh <sha>`. The annotation title names the stage.

## Before Xcode (npm / cap sync)

| Message | Cause and fix |
| --- | --- |
| `The engine "node" is incompatible` / `EBADENGINE` | `setup-node` version below what Capacitor needs (Capacitor 9: Node 24+). |
| `npm ci` lockfile mismatch | `package.json` changed without `npm install` in `ios-app/`. Run it and commit `package-lock.json`. |
| "The bundle ID ... is not registered" | The App ID isn't registered, or a different bundle ID was used. The user registers it at developer.apple.com → Identifiers. |
| "App Store Connect has no app for ..." | The App Store Connect app record is missing. The user creates it in App Store Connect → Apps → "+". |
| "Apple refused the API key" (401) | The key was revoked, or the Key ID and Issuer ID don't match. |
| "ASC_KEY_P8 is not a valid .p8 key" | The secret was pasted without its BEGIN and END lines, or it was cut short. |
| "The App Store Connect key settings are missing" | One of the three secrets is empty. |
| "Could not turn on Push Notifications / Associated Domains" | The key may not edit identifiers. The user ticks both capabilities on the App ID (developer portal → Identifiers), or gives the key Admin access. Re-run. |
| "The API key is not allowed to do this" (403) | The key's role is too low. It needs App Manager or Admin, plus access to certificates. |

## compile (simulator, unsigned)

| Message | Cause and fix |
| --- | --- |
| `xcodebuild: error: The project ... does not contain a scheme named "App"` | The shared scheme isn't committed (`xcshareddata/xcschemes/App.xcscheme`). |
| `Missing package product 'Capacitor...'` / SPM resolve errors | Run `npx cap sync ios` and commit `ios/App/CapApp-SPM/Package.swift`. Keep plugin majors in step with core. |
| Swift `error:` lines | Fix the Swift code. The line gives file:line. Common causes: an optional not unwrapped, UI touched off the main thread, an `@objc` method signature missing `CAPPluginCall`. |
| `iOS deployment target ... is set to X, but the range of supported deployment target versions is` | Raise `IPHONEOS_DEPLOYMENT_TARGET` to the Capacitor minimum (Capacitor 9: iOS 16). |
| Xcode too old for the SDK | Pin a newer Xcode with `DEVELOPER_DIR=/Applications/Xcode_<v>.app/Contents/Developer` in the job env (list images in actions/runner-images). Don't use `macos-latest`. |

## archive (signed)

| Message | Cause and fix |
| --- | --- |
| `No Accounts` / `No signing certificate "iOS Distribution" found` | The key can't create certificates. It needs a Team key with App Manager or Admin and "Access to Certificates, Identifiers & Profiles". Or the team has hit the certificate limit: the user revokes an unused distribution certificate. |
| `No profiles for 'com.roundsdrinks.app' were found` | `-allowProvisioningUpdates` or the `-authenticationKey*` flags are missing on that step, or the App ID lacks a capability that the entitlements ask for. |
| `Provisioning profile ... doesn't include the com.apple.developer.applesignin entitlement` | Enable Sign in with Apple on the App ID (grouped with the primary App ID used by the web Services ID). Re-run. |
| `... doesn't include the aps-environment entitlement` / `... com.apple.developer.associated-domains` | The App ID lacks Push Notifications or Associated Domains. See the `capabilities` annotation above, or the user ticks them on the App ID. Re-run. |
| `requires a development team` | `TEAM_ID` is empty, because the `asc.mjs team` step failed earlier. Read that annotation. |

## export (upload to App Store Connect)

| Message | Cause and fix |
| --- | --- |
| `The bundle version must be higher than the previously uploaded version` | A build number was reused. It comes from `run_number.run_attempt`, so only a manual `CURRENT_PROJECT_VERSION` override or a renamed workflow (which resets `run_number`) causes this. Add an offset. |
| `Invalid large app icon ... can't be transparent` | Icon has alpha. Run `make-icons.mjs` again (it flattens onto navy). |
| `Missing purpose string in Info.plist` (ITMS-90683) | Add the `NS...UsageDescription` that a linked framework needs. |
| `Missing Info.plist value ... UISupportedInterfaceOrientations` / iPad multitasking | iPhone-only builds need `TARGETED_DEVICE_FAMILY = 1`. If iPad is ever turned on, it needs all four orientations. |
| `The provided entity includes an attribute with a value that has already been used` | The same version and build is already uploaded. Re-run, which bumps `run_attempt`. |
| `Authentication failed` / `Unable to upload` | The key lacks App Manager, or Apple's service is down (check developer.apple.com/system-status). |

## After upload

- The build is missing from TestFlight after 30 min: Apple emails the account holder about processing problems (ITMS codes). Ask the user to check that email or the build's status in App Store Connect.
- "Missing Compliance": already answered by `ITSAppUsesNonExemptEncryption = false`. If it still shows, the user answers "None" once in App Store Connect.
