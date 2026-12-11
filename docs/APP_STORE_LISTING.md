# App Store listing pack (draft, 2026-12-11)

Draft text for App Store Connect. The account owner pastes it in and submits; nothing here has been sent to Apple.
Before submitting, check that each claim is still true of the build.

## App information

| Field | Value |
| --- | --- |
| Name (30) | Rounds: Skip the Bar Line |
| Subtitle (30) | Order drinks from your phone |
| Bundle ID | com.roundsdrinks.app |
| Primary category | Food & Drink |
| Secondary category | Lifestyle |
| Age rating | 17+. Answer "Frequent/Intense" for Alcohol, Tobacco or Drug Use or References. |
| Privacy policy URL | https://roundsdrinks.onrender.com/privacy |
| Support URL | https://roundsdrinks.onrender.com/support |
| Copyright | 2026 Rounds |
| Price | Free |

If "Rounds" alone is taken, use the longer name. The name and subtitle must each fit in 30 characters.

## Promotional text (170)

> Order at a packed bar without waving for attention. Pay on your phone, get a pickup code, and your phone buzzes when your drinks are ready.

## Description

> Rounds gets you a drink at a busy bar without the wait.
>
> Scan the bar's QR code, pick your drinks and pay on your phone. You get a pickup code, such as Blue Anchor 12. Your phone buzzes when the bartender starts on your order, and again when it's ready. Walk up, show your code and go.
>
> FOR GUESTS
> • Order and pay from your phone. Nobody needs to catch the bartender's eye.
> • You're charged only once a bartender takes your order.
> • A notification tells you when your drinks are ready.
> • Open a tab with one card hold and order rounds all night. It closes with one tap.
> • Your pickup code shows full screen at full brightness, so it reads easily in a dark bar.
> • Sign in with Apple, with Hide My Email.
>
> FOR BARTENDERS
> • New orders arrive in one queue, with a buzz and a badge.
> • Scan a guest's code to find the order at once.
> • Big tips stand out, so generous guests get recognized.
>
> Rounds is for guests aged 21 and over. Please drink responsibly.

Every line above must match the build that is submitted. While live payments are off, the hosted site runs a labelled
simulation, and the description must not promise real payments. Either submit after the first bar goes live, or say
"Preview: try every screen with demo mode" at the top.

## Keywords (100, comma-separated, no spaces)

```
bar,drinks,order,tab,cocktail,beer,pickup,nightlife,bartender,pub,club,menu,tip,line,queue
```

## Screenshots

- **Required size:** 6.9" iPhone, portrait, 1320 × 2868 px. Apple scales these for smaller phones.
- **Frames:**
  1. The menu: "Order without the wait".
  2. Checkout with tip choices: "Pay on your phone".
  3. The pickup code at full brightness: "Show your code at the bar".
  4. The bartender's queue: "Bartenders see every order".
  5. An open tab: "Keep a tab all night".
- Make them from demo mode, so no real person's data appears.

## Notes for the reviewer (App Review Information)

> Rounds lets bar guests order and pay from their phone, and lets bartenders work the orders.
>
> No account is needed to review it. On the first screen, tap "Try demo mode". It is a separate simulated world: payments and the bar's point-of-sale are simulated, and nothing is charged. In demo mode you can switch between Guest, Bartender and Manager to see each side.
>
> To try the native features:
> 1. As a Guest, add a drink and check out. Allow notifications when asked.
> 2. Switch to Bartender. The new order arrives with a buzz.
> 3. Claim the order. The guest is notified that the bartender has it.
> 4. Mark the drinks ready. The guest gets "Your drinks are ready", and the pickup code shows at full brightness.
> 5. Scan the pickup code from the Bartender screen with the camera. This uses Apple's Vision framework.
>
> Sign in with Apple is also available. Google sign-in is hidden inside the app.
>
> The app is for people aged 21 and over.

**Check before sending:**
- Push notifications reach demo sessions only if the server sends them. Today the demo world never sends push notices (by design, so it can't reach real devices), so steps 1–4 show in-app buzzes and banners but no lock-screen notifications.
- Either reword steps 1–4, or give the reviewer a real test account on a test venue.

## Export compliance

`ITSAppUsesNonExemptEncryption` is already `false` in Info.plist: the app uses only standard HTTPS.

## App Privacy ("nutrition label")

To match `/privacy`:
- **Contact info:** email and name. Used for app functionality; linked to the user.
- **Identifiers:** user ID. Used for app functionality; linked to the user.
- **Purchases:** purchase history (orders). Used for app functionality; linked to the user.
- **Financial info:** card details are handled by Square's form. Rounds never receives card numbers, so declare only what `/privacy` says Rounds stores.
- **Diagnostics:** none collected by Rounds.
- **Tracking:** none.
