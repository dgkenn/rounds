# What we need from the pilot bar, and how to get it

Written 2026-12-08 from a photo of the bar's service station and Toast's current documentation. Items marked **confirm** come from documentation and have not yet been checked on the bar's own account.

## What the photo tells us

- **The bar runs Toast.** A Toast countertop terminal (it looks like a Toast Flex) sits on a Toast-branded cash drawer. That matches Rounds' Toast adapter, which reads the menu and orders and writes nothing to Toast.
- **Card payments almost certainly go through Toast at the register.** Rounds takes its own payments through the bar's Square account, as the owner decided. Rounds sales then reach Toast through one nightly close-out check, paid with an "Other" payment type called "Rounds".
- **Rounds needs its own device behind the bar.** Toast's support pages recommend removing non-Toast apps from Toast devices, so the bartender screen cannot run on that terminal. There is counter space beside it for a tablet on a stand.
- **The photo cannot show** how many terminals there are, Toast Go handhelds, printers, kitchen screens, the Wi-Fi, or where the QR code would sit. Those are asked below.

## The list

Who: **O** = owner or Toast admin, **M** = manager, **We** = us.

### Toast (about 30 minutes in Toast Web, with the owner driving)

| # | What we need | Why | How to get it | Who |
|---|---|---|---|---|
| 1 | **Toast API credentials** (client ID and client secret) | Read the menu and orders, and verify the nightly close-out | Toast Web: **Integrations → Toast API access → Manage credentials → Standard API** (**confirm**: this path is from our earlier notes; Toast's page on creating credentials was not read). Select `menus:read`, `orders:read`, `restaurants:read` and `config:read`; Toast lists all four for Standard access, and all are read-only. If the option is missing, ask Toast support to enable Standard API access (one Toast page says credentials come from support). **Confirm:** whether their Toast plan includes it. | O |
| 2 | **Restaurant GUID** | Names the location in every Toast call | Signed in to Toast Web, open `https://www.toasttab.com/restaurants/admin/export/restaurantidmapping`; it downloads a CSV with the GUID. Or ask a live agent in Toast's support chat. | O |
| 3 | **A "Rounds" Other payment type**, with **Tips Enabled** | The close-out check is paid with it, which is how Rounds finds its check, and the tip goes on it | Toast Web: **Finance → Related → Settings → Other payment options → + Add**, name it "Rounds", turn on **Tips Enabled**, then **Save** and **publish**. We read its ID through `config:read`. | O |
| 4 | **Business day cutoff and time zone** | They decide which night an order belongs to | We read both through `restaurants:read`. Only Toast support can change them, so we match theirs rather than ask them to change. | We |
| 5 | **Tax on drinks** | Rounds prices must match what Toast charges, or the close-out shows a discrepancy | Read the tax rates through `config:read` and confirm with the manager. In Boston it is **7%** (6.25% state plus 0.75% local meals excise). Rounds defaults to 6.25%, so set the venue's tax in Rounds to match. Also confirm prices are shown before tax. | We + M |
| 6 | **Which drinks Rounds sells** | The guest menu | The manager picks menu groups after a dry-run import (`npm run bridge -- import-menu --dry-run`), then approves the import in the Manager screen. Prices come from Toast. | M |
| 7 | **Who rings in the close-out**, under which employee, job and revenue center | Decides whose sales and tips the Rounds check counts as in Toast | Decide with the manager. Suggested: the closing manager, under a "Rounds" job or their own login. | M |
| 8 | **How tips reach bartenders** (pool or per person; payroll provider) | Rounds tips must land in the right paycheck | Ask the manager, then run the one-tip test from the roadmap (Phase 3): add a tip on the Rounds payment type and check it in the tips report and the payroll export. | M |
| 9 | **The bar's Toast rep** | Later: permission to write orders straight into Toast instead of a nightly sheet | Name and email from the owner. | O |

### Square (the bar's own account)

| # | What we need | Why | How to get it | Who |
|---|---|---|---|---|
| 10 | **A Square account for the bar**, with its bank account | Guests' payments go straight to the bar | If they have none, the owner signs up at squareup.com. Only the owner enters business, ID and bank details. | O |
| 11 | **Connect Square to Rounds** | Lets Rounds hold and charge for the bar | The owner approves Rounds on Square's own sign-in page (OAuth). We never see their Square password. Built in the payments phase. | O |
| 12 | **What shows on guests' card statements**, and the refund policy | Fewer chargebacks; staff know what to say | Square Dashboard → account settings (statement descriptor); refund policy from the owner. | O |

### The bar itself

| # | What we need | How to get it | Who |
|---|---|---|---|
| 13 | **A tablet for the bartender screen**, with a stand and power, beside the Toast terminal | Android tablet or Chromebook with a camera: QR scanning needs a browser feature that iPad Safari lacks. We can supply one for the pilot. | We + O |
| 14 | **Wi-Fi** for the tablet, and phone signal along the bar | The network name and password are entered on the tablet by staff (not sent to us). We check signal at the bar on a walk-through. | M |
| 15 | **Where the QR codes go** (bar top, table tents) | Walk-through photo | We + M |
| 16 | **Staff list** for sign-in: names and emails of bartenders and managers, and who manages pilot nights | From the manager | M |
| 17 | **Pilot nights and hours** (non-peak), and a queue cap | Agree with the owner | O |
| 18 | **Licence holder's yes** that phone ordering, with the ID check at pickup, fits how they serve | Short written OK (email is fine) | O |

## How to collect it

1. **Send this list a few days ahead**, so the owner can make sure they can sign in to Toast Web as an admin.
2. **One 45-minute visit or video call with the owner at Toast Web.**
   - Items 1–3 are done in Toast Web, with the owner driving. They enter the API credentials straight into the Rounds settings file or, once hosted, the secret store. They never go by email or text.
   - Then a read-only health check (`npm run bridge -- health`) to prove the credentials work.
3. **A 30-minute walk-through with the manager** for items 5–8 and 13–17, on a quiet afternoon.
4. **The tip test (item 8)** on the first rehearsal night.

**We never ask for:** Toast or Square passwords, card numbers, bank details, or the Wi-Fi password.

## Answers this gives to earlier open questions

- *Does Standard access expose restaurant config and payment types?* Toast lists `config:read` and `restaurants:read` for Standard access, so the payment type ID, tax rates, closeout hour and time zone can be read, not typed in. **Confirm** on the bar's credentials.
- *The menu path for the Other payment type*: Finance → Related → Settings → Other payment options (Toast support).
- **New:** Boston's meals tax is 7%, not 6.25%.

Sources:
- [Toast: Standard API access scopes](https://doc.toasttab.com/doc/devguide/devApiAccessScopes.html)
- [Toast: Authentication and restaurant access](https://doc.toasttab.com/doc/devguide/authentication.html)
- [Toast: Locate my restaurant's GUID](https://support.toasttab.com/en/article/Locate-My-Restaurant-s-GUID?lang=en_US)
- [Toast: Other payment options](https://support.toasttab.com/en/article/Setting-Up-Other-Payment-Options)
- [Toast: Remove non-Toast apps from a Toast device](https://support.toasttab.com/en/article/Removing-Non-Toast-Apps-from-a-Toast-Device?lang=en_US)
- [Toast: Restaurant closeoutHour and business dates](https://doc.toasttab.com/doc/devguide/apiRestaurantBusinessDate.html)
- [Mass.gov: Local option excise taxes](https://www.mass.gov/local-option-excise-taxes)
- [Boston FY27 local revenue](https://www.boston.gov/departments/budget/fy27-local-revenue)
