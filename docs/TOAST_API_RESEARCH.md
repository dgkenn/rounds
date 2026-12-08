# Toast API research: making the read-only integration plug and play

Written 2026-12-08 from Toast's published OpenAPI specs and developer guide pages. No call was made to a real Toast account, and this file contains no credentials.

**Evidence level.** Field names below come from the OpenAPI 2.0 (Swagger) files Toast publishes for download:

| Spec | File | Version |
|---|---|---|
| Authentication | `toast-authentication-api.yaml` | 1.0.0 |
| Menus V2 | `toast-menus-api.yaml` | 2.7.0 |
| Menus V3 | `toast-menus-api-v3.yaml` | 3.7.0 |
| Orders | `toast-orders-api.yaml` | 2.23.0 |
| Restaurants | `toast-restaurants-api.yaml` | 1.0.0 |
| Configuration | `toast-config-api.yaml` | 2.5.0 |

All are under `https://doc.toasttab.com/toast-api-specifications/`. Behaviour such as rate limits, token rules and hostnames comes from developer guide pages. **UNCONFIRMED** marks anything no official page states. Nothing here is checked against a live response. That is still pilot step one (see section 11).

---

## 0. Summary: what blocks plug and play

1. **A false discrepancy on every tipped night (bug).** Toast documents `Check.totalAmount` as *"including discounts, taxes, and tip"*, and `Payment.amount` as *"excluding tips"*. `src/bridge/closeout.mjs:132` compares the sum of `payment.amount` with `check.total` (= `totalAmount`). On a real check with a tip these always differ, so verification would report `amount_mismatch` every night. The simulator hides the bug because it sets `totalAmount` to subtotal + tax with no tip (`simulator.mjs:72`).
2. **The production hostname is not in any official doc.** `ws-api.toasttab.com` (the default at `client.mjs:19`) appears only in third-party sources. Toast says Standard API access shows an **"API Access URL"** on the Credentials page in Toast Web. Make the owner copy it, and require `TOAST_API_HOST` in live mode.
3. **There is no sandbox for Standard API access.** *"Standard API access and analytics API access are only available in the production environment."* The first live test therefore reads the bar's real production data. That is acceptable because the calls are GET only.
4. **Login is limited to about twice an hour per IP.** The token is cached only in memory, so every server restart and every `npm run bridge` CLI run logs in again. A support session of 3 or more CLI commands in an hour exceeds Toast's documented limit. Toast may then suspend API access.
5. **A null `selection.item` aborts the whole night.** Toast documents that `item` *"can be null for GET requests … for gift cards and on special requests"*. `mapping.mjs:79` throws a schema error for the whole night when that happens.
6. **Refunds on the Rounds payment are ignored.** `Payment.refundStatus` (`NONE`/`PARTIAL`/`FULL`) and `Payment.refund` exist, but `mapping.mjs:73` does not read them. A check refunded in Toast still verifies as paid.
7. **Tax rates are not read.** The client never calls `/config/v2/taxRates`, which returns `rate` as a **decimal fraction** (6.25% → `0.0625`). The 7% Boston drink tax must still be typed in by hand.
8. **Tax-inclusive items are not blocked.** `MenuItem.taxInclusion` (`TAX_INCLUDED`/`TAX_NOT_INCLUDED`/`SMART_TAX`) is not read, so a tax-inclusive drink would be priced wrong.

Everything else (paths, header, login body, `businessDate` format, field names for selections, payments, `otherPayment` and restaurant settings) matches the published specs.

---

## 1. Authentication

**Endpoint.** `POST https://{host}/authentication/v1/authentication/login`, with `Content-Type: application/json`. The spec's `basePath` is `/authentication/v1` and its path is `/authentication/login`.

**Request body** (`AuthenticationRequest`):
```json
{ "clientId": "…", "clientSecret": "…", "userAccessType": "TOAST_MACHINE_CLIENT" }
```
The spec says: "Always include the `userAccessType` value and set it to `TOAST_MACHINE_CLIENT`."

**Response 200** (`AuthenticationResponse`). This is the developer guide example with an invented token:
```json
{
  "@class": ".SuccessfulResponse",
  "token": {
    "tokenType": "Bearer",
    "scope": null,
    "expiresIn": 19168,
    "accessToken": "<JWT>",
    "idToken": null,
    "refreshToken": null
  },
  "status": "SUCCESS"
}
```
- `token.expiresIn` (integer) is the number of seconds the token stays valid. The guide says the lifetime "depends on the Toast API environment". The guide example shows `19168` and the spec example shows `86400`. **Do not hard-code a lifetime.**
- `token.scope` is always `null`. The scopes are inside the JWT. `idToken` and `refreshToken` are "for internal use only".
- The JWT also carries an `exp` claim (UNIX time). The token-refresh page refers to `exp`, and our use of `expiresIn` is equivalent.
- **401** returns an `ErrorMessage` (section 8) when the credentials are invalid.

**Reuse rules** (token refresh and authentication rate limit pages):
- "Do not request a new authentication token more than twice in a one-hour period." This is enforced **by IP address**. The guidance is to reuse a token for "at least 30 minutes", to stay at "no more than one or two authentication tokens per day", and that Toast may suspend access after excessive token requests.
- A client "*must* request a new authentication token during the last one-minute period" before expiry. Otherwise it can re-authenticate after expiry.
- "Multiple requests for authentication tokens during the same period of token validity will return the same token."
- On a 401, the client "must stop using this token and must request a new token".
- Cache one token for all locations.
- Authentication responses carry no rate-limit headers.

**Header.** `Toast-Restaurant-External-ID: <restaurant GUID>`. "All requests to location-specific API resources MUST include this header." For `/ordersBulk` it "must be the GUID of an individual restaurant. It cannot be the GUID of a restaurant group." Every spec in scope marks it `required: true`.

---

## 2. Hosts and environments

- **Production hostname: UNCONFIRMED from official pages.** The guide uses only `[toast-api-hostname]`. The environments page says "You receive the hostname for the production environment when your integration is approved to go live." For Standard API access, the Credentials page in Toast Web offers a copyable **"API Access URL"**. `ws-api.toasttab.com` appears only in third-party listings.
- **Sandbox.** Sandbox hostnames are issued by the Toast integrations team to partner and custom integrations. The sandbox runs 9 a.m. to 6 p.m. ET. Standard API access cannot use it: "Standard API access and analytics API access are only available in the production environment". The Standard API overview also lists "Sandbox access" under what is not included.
- **Separate client per environment.** "You must register a separate API client account for each environment."
- **Credentials** live in Toast Web under Integrations → Toast API access → Manage credentials → (down arrow) Standard API. Each credential set can be limited to specific locations. The activation email lists location names **and GUIDs**, which is another way to get the restaurant GUID.
- **Standard access is GET only.** "Standard API access only supports `GET` requests." A POST returns 403. "Standard API access only supports `menus /v2` endpoints." V3 returns 403.

---

## 3. Rate limits

From the rate limiting page:

| Scope | Limit |
|---|---|
| Global and default per-API limit, per client | **20 requests/second** and **10,000 requests/15 minutes**. Counted per restaurant when `Toast-Restaurant-External-ID` is sent, otherwise per IP |
| `GET /menus/v2/menus` | **1 request/second per location** |
| `GET /menus/v2/metadata` | default limit |
| `GET /orders/v2/ordersBulk` | **5 requests/second per client per location**. Historical `startDate`/`endDate` ranges must be at most one month, with calls spaced 5–10 seconds apart. Toast recommends the orders-updated webhook instead of polling |
| Authentication login | at most 2 tokens per hour, by IP (section 1) |
| Config endpoints | default limit. No specific limit is documented |

- **When a limit is exceeded,** Toast returns HTTP **429**.
- **Response headers:**
  - `X-Toast-RateLimit-By` = `GLOBAL` | `API` | `ENDPOINT` (or `ACCOUNT`)
  - `X-Toast-RateLimit-Remaining`
  - `X-Toast-RateLimit-Reset` (UNIX epoch seconds)
  - `Retry-After` (seconds, on 429 responses)
- **On a 429,** stop sending requests and resume after `Retry-After` or `X-Toast-RateLimit-Reset`.
- **Menu caching.** `GET /menus/v2/metadata` returns `{ restaurantGuid, lastUpdated }`. Toast "strongly recommends that you do not make a call to the `/menus` endpoint unless the date and time returned by the `/metadata` endpoint is more recent than the `lastUpdated`" value from the last `/menus` response.

---

## 4. Menus (V2 is the right choice)

- **Which version.** Both spec headers say: "Ordering integrations should use menus API V3. Other integration types should continue to use menus API V2 until further notice." V3 "only supports ordering partners", needs the `menus.channel:read` scope, and returns only entities visible to that partner. The V3 spec has no `visibility` field. **Standard access supports only V2.** Keep `/menus/v2/menus`.
- **Scope.** `menus:read`.
- **Errors.** 404 means "No published data was found for the restaurant". 503 means a menus service outage.

**Response structure** (`Restaurant` definition):
```
{ restaurantGuid, lastUpdated, restaurantTimeZone,
  menus: [Menu],
  modifierGroupReferences:   { "<referenceId>": ModifierGroup },
  modifierOptionReferences:  { "<referenceId>": ModifierOption },
  preModifierGroupReferences:{ "<referenceId>": PreModifierGroup } }
Menu      { name, guid, multiLocationId, masterId, description, posName, posButtonColorLight, posButtonColorDark,
            highResImage, image, visibility, availability { alwaysAvailable, schedule[] }, menuGroups: [MenuGroup] }
MenuGroup { name, guid, multiLocationId, masterId, description, posName, posButtonColor*, image, visibility, itemTags,
            menuGroups: [MenuGroup] (nested), menuItems: [MenuItem], combos (reserved) }
MenuItem  { name, kitchenName, guid, multiLocationId, masterId, description, posName, posButtonColor*, image, visibility,
            price (number|null), pricingStrategy, pricingRules, isDeferred, isDiscountable, salesCategory {guid,name,plu},
            taxInfo: [taxRateGuid], taxInclusion, itemTags, plu, sku, calories, contentAdvisories, unitOfMeasure, portions,
            prepTime, prepStations, modifierGroupReferences: [int], eligiblePaymentAssistancePrograms, allergens (reserved),
            length/height/width/dimensionUnitOfMeasure/weight/weightUnitOfMeasure, images, guestCount, sortOrder,
            catalogProductInfo, isComboParent, defaultModifiersFirst }
ModifierGroup  { name, guid, referenceId, multiLocationId, masterId, posName, visibility, pricingStrategy, pricingRules,
                 defaultOptionsChargePrice (YES|NO), defaultOptionsSubstitutionPricing, minSelections, maxSelections,
                 requiredMode (REQUIRED|OPTIONAL_FORCE_SHOW|OPTIONAL), isMultiSelect, preModifierGroupReference,
                 modifierOptionReferences: [int] }
ModifierOption { referenceId, name, kitchenName, guid, multiLocationId, masterId, description, posName, prepStations,
                 image, visibility, price, pricingStrategy, pricingRules, salesCategory, taxInfo, modifierOptionTaxInfo
                 {taxRateGuids, overrideItemTaxRates}, itemTags, plu, sku, calories, contentAdvisories, unitOfMeasure,
                 isDefault, shouldChargePrice, allowsDuplicates, portions, prepTime, modifierGroupReferences, … }
```

**Item fields:**
- **Identifiers.** `MenuItem.guid` is the per-restaurant Toast ID. Menus V2 has **no `externalId` on menu items**, so our use of `guid` as Rounds' `externalId` is correct. `multiLocationId` (a string, replacing the deprecated integer `masterId`) is shared by versions of the same entity across locations in a management group. It matters only if the bar has more than one location.
- **`price`** (double, nullable) is the "fully resolved" price:
  - `BASE_PRICE` gives the base price.
  - `MENU_SPECIFIC_PRICE` is resolved per menu, so **the same item GUID can appear in two menus with different prices**.
  - `TIME_SPECIFIC_PRICE` gives the default base price, and `pricingRules` hold the timed prices.
  - `SIZE_PRICE` and `OPEN_PRICE` give `null`.
  - `pricingStrategy` enum: `BASE_PRICE | MENU_SPECIFIC_PRICE | TIME_SPECIFIC_PRICE | SIZE_PRICE | OPEN_PRICE`.
- **`taxInclusion`** is one of `TAX_INCLUDED | TAX_NOT_INCLUDED | SMART_TAX`. `taxInfo` is an array of tax-rate GUIDs. Look those up through `/config/v2/taxRates`.
- **Hidden items.** `visibility` is an array drawn from `POS | KIOSK | GRUBHUB (deprecated) | TOAST_ONLINE_ORDERING | ORDERING_PARTNERS`. "The `visibility` array is empty if the menu entity is not configured to be visible for any of the use cases." An item is on the register when `visibility` includes `"POS"`. Menus and groups carry their own `visibility` too. **UNCONFIRMED:** whether an item's array already reflects a hidden parent menu or group.
- **Missing names.** An empty or null `name` is replaced with the string `Missing name`.
- **Modifier groups.**
  - `modifierGroupReferences` keys are the `referenceId` as a string, for example `"3"`.
  - A group is required when `requiredMode: "REQUIRED"` or `minSelections >= 1`.
  - Group `pricingStrategy` of `NONE` means option prices are on each option. `SIZE_PRICE`, `SEQUENCE_PRICE` and `SIZE_SEQUENCE_PRICE` need `pricingRules`.
  - With `isDefault: true`, a default option's price is added to the item when `defaultOptionsChargePrice` is `YES` (the default) or the option's `shouldChargePrice` is true.

---

## 5. Orders

**`GET /orders/v2/ordersBulk`.** Scope `orders:read`. The header is required.

| Param | Documented |
|---|---|
| `businessDate` | string `yyyymmdd`. Returns orders *opened* (or promised, if scheduled) on that business day. Does **not** return orders created earlier but modified that day |
| `startDate` / `endDate` | an alternative to `businessDate`: ISO-8601 with milliseconds, for example `2016-01-01T14:13:12.000+0400`, URL-encoded. Filters by **modified** time. Start is inclusive and end exclusive. Start must be after 2015-12-01. Range at most one month |
| `pageSize` | maximum **100** |
| `page` | 1-based sequence number |

- **Response.** A JSON array of `Order`.
- **Pagination.** Responses carry `Link` headers with `rel="first" | "self" | "prev" | "next"`. `/ordersBulk` "does not return a `last` link" and does not return `Toast-Total-Result-Count`. **UNCONFIRMED:** that a missing `rel="next"` marks the last page, and what Toast returns for a page past the end (an empty array is likely).
- **Errors.** 400 means unsupported data. 500 is an internal error.

**Fields for a nightly close-out check paid with an OTHER payment.** Money values are JSON numbers (double) in dollars. Business dates are integers `yyyyMMdd`.

| Object | Field | Type and meaning |
|---|---|---|
| Order | `guid`, `entityType` (`"Order"`), `externalId` | ids |
| Order | `businessDate` | integer yyyyMMdd. "Response only" |
| Order | `voided`, `voidDate`, `voidBusinessDate` | boolean / date-time / integer |
| Order | `deleted`, `deletedDate` | boolean. `deletedDate` is the UNIX epoch when not deleted. Set, for example, when a check is combined into another order |
| Order | `openedDate`, `modifiedDate`, `paidDate`, `closedDate`, `createdDate` | ISO date-time, for example `2025-02-07T08:00:00.000-0800` |
| Order | `source` | for example `"In Store"`, `"API"` |
| Order | `createdInTestMode` | boolean |
| Check | `guid`, `entityType` (`"Check"`), `displayNumber`, `tabName` | ids |
| Check | `amount` | "total calculated price of the check including discounts and service charges. … does not include gratuity or taxes" |
| Check | `taxAmount` | "Includes service charge and item level taxes" |
| Check | `totalAmount` | "total … including discounts, taxes, **and tip**. Not affected by refunds." |
| Check | `paymentStatus` | `OPEN` \| `PAID` \| `CLOSED`. A `CLOSED` check can go back to `OPEN` |
| Check | `voided`, `voidBusinessDate`, `deleted`, `taxExempt` | booleans / integer |
| Check | `appliedDiscounts[]`, `appliedServiceCharges[]`, `refundDetails[]` | arrays |
| Check | `selections[]`, `payments[]` | arrays |
| Selection | `guid`, `entityType` (`"MenuItemSelection"`) | ids |
| Selection | `item` (ConfigReference) | `{ guid, entityType: "MenuItem", multiLocationId, externalId (deprecated) }`. **Can be `null` on GET** (gift cards, special requests) |
| Selection | `itemGroup` | `{ guid, entityType: "MenuGroup" }` |
| Selection | `displayName` | string |
| Selection | `quantity` | double. Discrete items are whole numbers |
| Selection | `preDiscountPrice` | "Gross sale price for this selection. Excludes tax." |
| Selection | `price` | "Net price … after considering discounts (including discounts at the check level), quantity adjustments, and modifier prices" |
| Selection | `receiptLinePrice` | unit price, without quantity, discounts or modifiers. Includes tax for tax-inclusive items |
| Selection | `tax` | "total tax amount for this selection" |
| Selection | `appliedTaxes[]` | `{ guid, entityType, taxRate:{guid}, name, rate, taxAmount, type }` |
| Selection | `voided`, `voidDate`, `voidBusinessDate`, `voidReason` | void fields |
| Selection | `selectionType` | `NONE \| OPEN_ITEM \| SPECIAL_REQUEST \| PORTION \| HOUSE_ACCOUNT_PAY_BALANCE \| TOAST_CARD_SELL \| TOAST_CARD_RELOAD` |
| Selection | `modifiers[]` | nested Selections |
| Selection | `refundDetails` | `{ refundAmount, taxRefundAmount, tipRefundAmount, refundTransaction:{guid}, refundBusinessDate, refundDate, openAmountRefund }` |
| Selection | `taxInclusion` | `INCLUDED \| NOT_INCLUDED \| INHERITED` |
| Payment | `guid`, `entityType` (`"OrderPayment"`), `orderGuid`, `checkGuid` | ids |
| Payment | `type` | `CASH \| CREDIT \| GIFTCARD \| HOUSE_ACCOUNT \| REWARDCARD \| LEVELUP \| TOAST_SV \| OTHER \| UNDETERMINED` |
| Payment | `otherPayment` (ExternalReference) | `{ guid, entityType: "AlternatePaymentType", externalId }`. "Required when the payment type is `OTHER`" |
| Payment | `amount` | "The amount of this payment, excluding tips." |
| Payment | `tipAmount` | "The amount tipped on this payment." |
| Payment | `amountTendered` | excludes tip |
| Payment | `paidDate` | date-time |
| Payment | `paidBusinessDate` | integer yyyyMMdd, "on which this payment was first applied" |
| Payment | `paymentStatus` | documented as "The status of this payment when the type is `CREDIT`". Values: OPEN, PROCESSING, AUTHORIZED, ERROR, ERROR_NETWORK, DENIED, PROCESSING_VOID, CANCELLED, CAPTURE_IN_PROGRESS, **CAPTURED**, **VOIDED**, plus deprecated values. The spec's own POST-response example shows `CAPTURED` on an `OTHER` payment |
| Payment | `voidInfo` | `{ voidUser, voidApprover, voidDate, voidBusinessDate, voidReason }` |
| Payment | `refundStatus` | `NONE \| PARTIAL \| FULL` |
| Payment | `refund` | `{ refundAmount (excludes tip), tipRefundAmount, refundDate, refundBusinessDate, refundTransaction:{guid, entityType} }` |

**UNCONFIRMED:**
- How a voided **OTHER** payment appears, whether `paymentStatus: "VOIDED"`, a `voidInfo` object, or both.
- Whether voided selections still carry non-zero `price` and `tax`. They are presumably excluded from `check.amount`.
- Whether Toast computes tax per selection and then sums, or on the check total. This is open question 2. `taxRates.roundingType` is documented (section 7), but where the rounding happens is not.

---

## 6. Restaurants

`GET /restaurants/v1/restaurants/{restaurantGUID}`. Scope `restaurants:read`.
- **Required inputs.** The path GUID **and** the `Toast-Restaurant-External-ID` header are both required. Optional query `includeArchived` (default false).
- **Response** `RestaurantInfo`: `{ guid, general, urls, location, schedules, delivery, onlineOrdering, prepTimes }`.
- **`general` fields:**
  - `name`, `locationName`, `locationCode`, `description`
  - **`timeZone`**: an IANA name, for example `America/New_York`
  - **`closeoutHour`**: an integer, "set to a value from 0-12 (midnight to noon) in the Business Day Cutoff field"
  - `managementGroupGuid`, `currencyCode`, `firstBusinessDate` (integer), `archived` (boolean)
- **404** when the GUID is invalid, or when the restaurant is archived and `includeArchived` is not set.
- **UNCONFIRMED:** what happens when the path GUID and the header GUID differ. Probably 403 or 404. Our client always sends the same value.
- **Second source for the time zone.** Menus V2 also returns `restaurantTimeZone`. It can fill in the time zone if `restaurants:read` is not granted, but there is no closeout hour there.

---

## 7. Configuration: alternate payment types and tax rates

Scope `config:read` covers both. Responses are arrays of at most 300 items per page. Pagination uses page tokens:
- Read the `Toast-Next-Page-Token` response header and pass it back as `?pageToken=`. The header is absent on the last page.
- If the restaurant publishes changes mid-pagination, Toast returns **409**. Restart without `pageToken`.
- Optional `lastModified` query (date-time, for example `2024-06-20T00:00:00.000%2B0000`).
- "The configuration API does not return information about entities that you have removed … or archived."

**`GET /config/v2/alternatePaymentTypes`** → `[AlternatePaymentType]`, with fields `{ guid, entityType, externalId, name }`. There is also `GET /config/v2/alternatePaymentTypes/{guid}`. No "tips enabled" or "show on POS" flag is exposed, so confirm the Toast Web settings by hand (section 11).

**`GET /config/v2/taxRates`** → `[TaxRate]`. Also available: `/config/v2/taxRates/{guid}`.
```
TaxRate { guid, entityType, name, isDefault (boolean),
          rate (double): PERCENT → decimal fraction ("if the tax rate is 6.25%, then rate is 0.0625"); FIXED → currency amount; NONE → null,
          type: PERCENT | FIXED | TABLE | NONE | EXTERNAL,
          roundingType: HALF_UP | HALF_EVEN | ALWAYS_UP | ALWAYS_DOWN (PERCENT only, else null),
          taxTable: [{ start, end, tax, pattern }],
          conditionalTaxRates: [{ condition, rate }] }
```
- **UNCONFIRMED:** the unit of `conditionalTaxRates[].rate`. The spec calls it "The percentage rate", which is ambiguous between `0.07` and `7`.
- **Note** that `Selection.appliedTaxes[].rate` is described only as "a fixed amount, a percentage, or null".

---

## 8. Errors

**Shape** (`ErrorMessage`, in every spec):
```json
{ "status": "…", "code": 10025, "message": "…", "messageKey": null, "fieldName": null, "link": null,
  "requestId": "…", "developerMessage": "…", "errors": [], "canRetry": null }
```
`messageKey`, `fieldName` and `canRetry` are unused. Log `requestId` and `code`, never the request body.

| Status | Documented meaning |
|---|---|
| 400 | known error or malformed request |
| 401 | token missing, expired, malformed, or not from the login endpoint. Get a new token |
| 403 | missing scope (for example `orders:read`); `Toast-Restaurant-External-ID` names a location the client cannot access; header missing; a non-GET call, or menus V3, with Standard access |
| 404 | unknown resource. For menus: no published menu. For restaurants: invalid or archived GUID |
| 409 | conflict, including config published during page-token pagination |
| 429 | rate limited (section 3) |
| 500 / 502 / 504 | server or gateway errors. Clients must handle 5xx. Menus also documents 503 |

**Header mismatch.** A GUID the credentials cannot access gives **403**. A wrong-format or unknown GUID gives **UNCONFIRMED** behaviour (403 or 404).

---

## 9. Our code compared with Toast's docs

Line numbers are as of this writing. "Spec" means the YAML files listed at the top.

### Blocking or high impact

| # | Where | What we assume | What Toast documents | Recommended change |
|---|---|---|---|---|
| 1 | `src/bridge/closeout.mjs:130-133`, `src/bridge/toast/mapping.mjs:87` | `check.total` (from `totalAmount`) should equal the sum of Rounds `payment.amount` | `totalAmount` = "including discounts, taxes, and tip"; `Payment.amount` = "excluding tips" (orders spec, Check and Payment) | Compare `sum(amount)` with `check.amount + check.taxAmount`, **or** compare `sum(amount + tipAmount)` with `totalAmount`. Add a test with a tipped check. Don't change an existing assertion; add the real-shape case |
| 2 | `src/bridge/toast/simulator.mjs:72` | `totalAmount = subtotal + tax` | includes tip | Set `totalAmount: dollars(subtotal + tax + tip)`. This will make #1 visible in tests, so fix #1 in the same change |
| 3 | `src/bridge/toast/client.mjs:19`, `src/server.mjs:39-40`, `.env.example:13-16` | default host `https://ws-api.toasttab.com` | no official page names the host. Standard access shows an "API Access URL" on the Credentials page ([credentials page](https://doc.toasttab.com/doc/devguide/devApiAccessCredentials.html)) | In live mode, require `TOAST_API_HOST`: no default, and refuse to start without it. Add it to `.env.example` and to `PILOT_BAR_CHECKLIST.md` item 1 ("copy the API Access URL"). Normalise a trailing slash or path. **UNCONFIRMED:** whether the copied value includes a path |
| 4 | `src/bridge/toast/client.mjs:16-17, 59-70` | in-memory token, one login per process | at most 2 tokens per hour per IP; reuse 30+ minutes ([auth rate limit](https://doc.toasttab.com/doc/devguide/apiAuthenticationRateLimit.html)) | Route CLI commands through the running server, or add an in-process login guard (at most 1 login per 30 minutes; on refusal, fail with a clear "wait" message). If cross-process caching is wanted, keep the token in OS-protected memory or a 0600 file, but AGENTS.md and the current design say the token is never persisted, so decide explicitly. Never log it |
| 5 | `src/bridge/toast/mapping.mjs:78-79` | every selection has `item.guid` | `item` "can be null for GET requests … gift cards and … special requests" | Don't throw. Emit an `unmatched` line (displayName, quantity, price) so verification reports `unexpected_item`. Skip `selectionType` `SPECIAL_REQUEST` at the top level |
| 6 | `src/bridge/toast/mapping.mjs:71-73` | Rounds payments have amount, tip and void only | `refundStatus` `NONE/PARTIAL/FULL`; `refund { refundAmount, tipRefundAmount, refundBusinessDate }` | Map `refundStatus`, `refundAmount` and `tipRefundAmount`. Treat `FULL` as not paid. Report `PARTIAL` as a discrepancy. Add a refunded-payment fixture (section 10) |
| 7 | `src/bridge/toast/client.mjs` (no method), `src/domain.mjs:283-292` | tax rate is a manager setting; "standard tax" is the most common `taxInfo` set | `GET /config/v2/taxRates` with `rate` as a decimal fraction for PERCENT, plus `type` and `roundingType` | Add `taxRates()` with the same page-token loop as payment types. Convert to basis points as `Math.round(rate * 10000)`, PERCENT only. Show the drink tax set (sum of the item's `taxInfo` rates) beside the manager's setting and warn on a difference. Keep the manager setting authoritative until a live check |
| 8 | `src/bridge/toast/mapping.mjs:49-56`, `src/domain.mjs:286-292` | price excludes tax | `MenuItem.taxInclusion`: `TAX_INCLUDED`, `TAX_NOT_INCLUDED`, `SMART_TAX` | Map `taxInclusion` and block anything but `TAX_NOT_INCLUDED` (new reason `tax_included_price`) |

### Medium

| # | Where | What we assume | What Toast documents | Recommended change |
|---|---|---|---|---|
| 9 | `mapping.mjs:48` | the first occurrence of an item GUID wins | with `MENU_SPECIFIC_PRICE`, `price` is resolved per menu, so the same GUID can carry different prices | Keep all occurrences. If prices differ, block with `variable_price`, or let the manager pick the menu |
| 10 | `mapping.mjs:53-55` | only item `visibility` matters | `Menu` and `MenuGroup` also have `visibility` | Require `POS` on the item **and** its ancestors (UNCONFIRMED whether Toast already propagates it). Treat a missing array as unknown, not visible |
| 11 | `mapping.mjs:82`, `closeout.mjs:117` | `selection.price` is the line price | `price` is net of item and check-level discounts and includes modifier prices. `preDiscountPrice` is gross | Map both. If they differ, report "discount applied in Toast" rather than a vague `price_mismatch`. Add `tax` per line |
| 12 | `mapping.mjs:85-87` | check state = voided/deleted flags only | `Check.paymentStatus` `OPEN/PAID/CLOSED`; `appliedServiceCharges`; `appliedDiscounts`; `taxExempt` | Map `paymentStatus` and warn when not `CLOSED`. Warn when service charges or discounts are present or `taxExempt` is true. The Other payment option's "Tax Exempt" and "Treat as Discount" settings must stay off |
| 13 | `mapping.mjs:64` | voided Rounds payment = `paymentStatus === 'VOIDED'` or `voidInfo` or `voided` | `paymentStatus` documented "when the type is `CREDIT`"; `voidInfo` is documented; there is no `voided` field on Payment | Keep the check (harmless). Mark the OTHER-payment void shape UNCONFIRMED until a live void is observed. Also treat `DENIED`, `CANCELLED`, `ERROR*` as not paid |
| 14 | `client.mjs:97-108` | the end of pages is an empty page | `Link` headers with `rel="next"`; no `last`; max `pageSize` 100 | Parse `Link` and stop when there is no `rel="next"`, keeping the empty-page and `maxPages` guards. Keep GUID de-duplication |
| 15 | `client.mjs:99-100` | back-to-back page requests | `/ordersBulk` allows 5 per second per location | Space page requests at least 200 ms apart (250 ms gives margin) |
| 16 | `client.mjs:46-49` | `Retry-After` only | also `X-Toast-RateLimit-Reset` (epoch seconds) and `X-Toast-RateLimit-Remaining` | Fall back to the Reset value when `Retry-After` is absent. Optionally pause when Remaining is 0 |
| 17 | `client.mjs:52, 120-133` | 409 → `rejected` | 409 during page-token pagination means config was published. Restart without `pageToken` | In `otherPaymentTypes()` and the new `taxRates()`, restart once from page 1 on a 409 |
| 18 | `client.mjs:88-92` | always fetch the full menu | Toast "strongly recommends" checking `GET /menus/v2/metadata` `lastUpdated` first. `/menus` is limited to 1 per second | Add `menuMetadata()`, store `lastUpdated` with the import, and skip `/menus` when it is unchanged |
| 19 | `client.mjs:112-118` | 403 → null (manager types settings); other statuses throw | 404 also means archived | OK. Optionally fall back to the menus `restaurantTimeZone` for the time zone when `restaurants:read` is missing. Range-check `closeoutHour` 0–12 |
| 20 | `client.mjs:45` | 401/403 → `credentials` | 403 also covers a missing header or wrong location GUID, and a non-GET request | Include in the message the likely causes "scope not granted, or restaurant GUID not on these credentials". Parse `ErrorMessage.requestId` and `code` for support (no body logging) |
| 21 | `server.mjs:37` | `ROUNDS_TOAST_LIVE_READ=1` with a missing credential silently falls back to the simulator | (local design) | When the flag is 1 and anything is missing, including `TOAST_API_HOST`, fail at start rather than simulate silently |

### Simulator and fixture shape gaps (low, but needed for "matches the real API")

| # | Where | Gap | Change |
|---|---|---|---|
| 22 | `simulator.mjs:146` | login response lacks `@class`, `idToken`, `refreshToken`. `expiresIn` is fixed at 86400 | Return the documented shape. Use a smaller `expiresIn`, for example 19168, so the refresh path is exercised |
| 23 | `simulator.mjs:142, 149-150, 160, 165, 168` | error bodies `{status:'ERROR'}` and `{message}` | Return the `ErrorMessage` shape `{status, code, message, requestId, developerMessage, errors:[]}` |
| 24 | `simulator.mjs:74-77` | selections lack `entityType`, `preDiscountPrice`, `tax`, `receiptLinePrice`, `selectionType`, `itemGroup`, `modifiers`. Payments lack `entityType`, `refundStatus`, `refund`, `voidInfo:null`, `paidDate`, `orderGuid`, `checkGuid`, `amountTendered` | Add them (see the section 10 fixture) |
| 25 | `simulator.mjs:153-157` | no `Link` headers; no 5/sec limit; no `startDate`/`endDate` | Emit `Link` `first/self/prev/next`. Optionally a 429 mode with `Retry-After` and `X-Toast-RateLimit-*` |
| 26 | `simulator.mjs:164-166` | no pagination; no `/config/v2/taxRates`; no `/menus/v2/metadata` | Add `taxRates` (rate `0.07`, PERCENT, HALF_UP), `metadata`, and a `pageSize` knob that emits `Toast-Next-Page-Token` |
| 27 | `fixtures.mjs:25-28, 44` | items lack `taxInclusion`, `multiLocationId`, `masterId`, `posName`, `kitchenName`, `salesCategory`, `plu`, `sku`, `itemTags`, `pricingRules`. Menus and groups lack `visibility` and `multiLocationId` | Add them. Include one `TAX_INCLUDED` item, one item hidden from POS (`visibility: []`), and one `MENU_SPECIFIC_PRICE` item appearing in two menus at two prices |
| 28 | `mapping.mjs:4-13` | header comment | It says money is decimal dollars and lists fields. Update it to note "`totalAmount` includes tip; `price` is net of discounts" |

### Confirmed matches (no change)

- Login path, body (`clientId`, `clientSecret`, `userAccessType: "TOAST_MACHINE_CLIENT"`), `token.accessToken`, `token.expiresIn` (seconds), refresh in the last 60 s (`client.mjs:69`), one re-login on 401 (`client.mjs:77-80`).
- `Toast-Restaurant-External-ID` on every GET (`client.mjs:76`), and `Authorization: Bearer`.
- `/menus/v2/menus` (V2 is the only version Standard access supports), and the `menus[] → menuGroups[] (nested) → menuItems[]` walk.
- Modifier groups as `modifierGroupReferences` maps keyed by `referenceId`, and `requiredMode`/`minSelections`/`pricingStrategy` names.
- `/orders/v2/ordersBulk?businessDate=yyyymmdd&page=&pageSize=100` (`client.mjs:100`), with `pageSize` 100 = the documented maximum.
- `Order.businessDate` as an integer yyyyMMdd (`fromToastDate` accepts it).
- `voided`/`deleted` flags, `checks[].selections[].item.guid`, `displayName`, `quantity`, `price`, `voided`.
- `payments[].type === "OTHER"`, `otherPayment.guid`, `amount`, `tipAmount`.
- `/restaurants/v1/restaurants/{guid}` → `general.timeZone`, `general.closeoutHour`.
- `/config/v2/alternatePaymentTypes` with `pageToken` / `Toast-Next-Page-Token` (`client.mjs:120-133`), with fields `guid` and `name`.
- Scopes: `menus:read`, `orders:read`, `restaurants:read` and `config:read` are all listed for Standard API access.

---

## 10. Proposed fixtures (documented field names, invented values)

GUIDs are invented placeholders. Money is in dollars as JSON numbers, which is how Toast sends it. Fields marked `// UNCONFIRMED` are illustrative.

### 10.1 Login: `POST /authentication/v1/authentication/login` → 200
```json
{
  "@class": ".SuccessfulResponse",
  "token": {
    "tokenType": "Bearer",
    "scope": null,
    "expiresIn": 19168,
    "accessToken": "sim.jwt.placeholder",
    "idToken": null,
    "refreshToken": null
  },
  "status": "SUCCESS"
}
```
401 response:
```json
{ "status": "401", "code": 10000, "message": "Invalid credentials", "messageKey": null, "fieldName": null,
  "link": null, "requestId": "00000000-0000-4000-8000-000000000001", "developerMessage": null, "errors": [], "canRetry": null }
```
(The `code` and `message` values are UNCONFIRMED. The shape is documented.)

### 10.2 Menu metadata: `GET /menus/v2/metadata`
```json
{ "restaurantGuid": "11111111-1111-4111-8111-111111111111", "lastUpdated": "2026-12-07T21:14:03.123+0000" }
```

### 10.3 Menus: `GET /menus/v2/menus`
```json
{
  "restaurantGuid": "11111111-1111-4111-8111-111111111111",
  "lastUpdated": "2026-12-07T21:14:03.123+0000",
  "restaurantTimeZone": "America/New_York",
  "menus": [
    {
      "name": "Bar", "guid": "22222222-0000-4000-8000-000000000001", "multiLocationId": "100000000001", "masterId": 100000000001,
      "description": "", "posName": "", "posButtonColorLight": "#FFFFFF", "posButtonColorDark": "#000000",
      "highResImage": null, "image": null, "visibility": ["POS", "TOAST_ONLINE_ORDERING"],
      "availability": { "alwaysAvailable": true },
      "menuGroups": [
        {
          "name": "Cocktails", "guid": "33333333-0000-4000-8000-000000000001", "multiLocationId": "100000000002", "masterId": 100000000002,
          "description": "", "posName": "", "image": null, "visibility": ["POS"], "itemTags": [], "menuGroups": [], "combos": null,
          "menuItems": [
            {
              "name": "Negroni", "kitchenName": "", "guid": "44444444-0000-4000-8000-000000000001",
              "multiLocationId": "100000000003", "masterId": 100000000003, "description": "Gin, Campari, vermouth",
              "posName": "", "image": null, "visibility": ["POS", "TOAST_ONLINE_ORDERING"],
              "price": 14.0, "pricingStrategy": "BASE_PRICE", "pricingRules": null,
              "isDeferred": false, "isDiscountable": true,
              "salesCategory": { "name": "Liquor", "guid": "55555555-0000-4000-8000-000000000001", "plu": "" },
              "taxInfo": ["66666666-0000-4000-8000-000000000001"], "taxInclusion": "TAX_NOT_INCLUDED",
              "itemTags": [{ "name": "Alcohol", "guid": "77777777-0000-4000-8000-000000000001" }],
              "plu": "", "sku": "", "calories": null, "unitOfMeasure": "NONE", "portions": [], "prepTime": null,
              "prepStations": [], "modifierGroupReferences": [], "eligiblePaymentAssistancePrograms": [], "sortOrder": null
            },
            {
              "name": "Old Fashioned", "kitchenName": "", "guid": "44444444-0000-4000-8000-000000000002",
              "multiLocationId": "100000000004", "masterId": 100000000004, "description": "", "posName": "", "image": null,
              "visibility": ["POS"], "price": 15.0, "pricingStrategy": "BASE_PRICE", "pricingRules": null,
              "taxInfo": ["66666666-0000-4000-8000-000000000001"], "taxInclusion": "TAX_NOT_INCLUDED",
              "plu": "", "sku": "", "unitOfMeasure": "NONE", "modifierGroupReferences": [1]
            },
            {
              "name": "Staff Shift Drink", "kitchenName": "", "guid": "44444444-0000-4000-8000-000000000003",
              "multiLocationId": "100000000005", "masterId": 100000000005, "description": "", "posName": "", "image": null,
              "visibility": [], "price": 0.0, "pricingStrategy": "BASE_PRICE", "pricingRules": null,
              "taxInfo": [], "taxInclusion": "TAX_NOT_INCLUDED", "plu": "", "sku": "", "unitOfMeasure": "NONE", "modifierGroupReferences": []
            }
          ]
        }
      ]
    }
  ],
  "modifierGroupReferences": {
    "1": {
      "referenceId": 1, "name": "Whiskey", "guid": "88888888-0000-4000-8000-000000000001", "multiLocationId": "100000000006",
      "masterId": 100000000006, "posName": "", "visibility": ["POS"], "pricingStrategy": "NONE", "pricingRules": null,
      "defaultOptionsChargePrice": "YES", "defaultOptionsSubstitutionPricing": "NO",
      "minSelections": 1, "maxSelections": 1, "requiredMode": "REQUIRED", "isMultiSelect": false,
      "preModifierGroupReference": null, "modifierOptionReferences": [2, 3]
    }
  },
  "modifierOptionReferences": {
    "2": { "referenceId": 2, "name": "Bourbon", "kitchenName": "", "guid": "99999999-0000-4000-8000-000000000001",
           "multiLocationId": "100000000007", "masterId": 100000000007, "visibility": ["POS"], "price": 0.0,
           "pricingStrategy": "BASE_PRICE", "taxInfo": [], "isDefault": true, "shouldChargePrice": true, "allowsDuplicates": false,
           "modifierGroupReferences": [] },
    "3": { "referenceId": 3, "name": "Rye", "kitchenName": "", "guid": "99999999-0000-4000-8000-000000000002",
           "multiLocationId": "100000000008", "masterId": 100000000008, "visibility": ["POS"], "price": 1.0,
           "pricingStrategy": "BASE_PRICE", "taxInfo": [], "isDefault": false, "shouldChargePrice": true, "allowsDuplicates": false,
           "modifierGroupReferences": [] }
  },
  "preModifierGroupReferences": {}
}
```
- The Negroni can be imported.
- The Old Fashioned is blocked because it has a required group with a priced option.
- The Staff Shift Drink is blocked because it is hidden from POS (`visibility: []`).

### 10.4 Orders: `GET /orders/v2/ordersBulk?businessDate=20261207&page=1&pageSize=100`
Response headers (documented `Link` form):
```
Link: <https://{host}/orders/v2/ordersBulk?businessDate=20261207&pageSize=100>; rel="first"
Link: <https://{host}/orders/v2/ordersBulk?businessDate=20261207&pageSize=100&page=1>; rel="self"
```
(No `rel="next"` on the last page. That is UNCONFIRMED but consistent with the guide.)

Body. Order A is the Rounds close-out check: 2 × Negroni live, 1 × IPA voided, 7% tax and a $5.00 tip, paid by OTHER "Rounds". Order B is a Rounds check later refunded in full in Toast.
```json
[
  {
    "guid": "aaaaaaaa-0000-4000-8000-000000000001", "entityType": "Order", "externalId": null,
    "openedDate": "2026-12-08T02:10:00.000-0500", "createdDate": "2026-12-08T02:10:00.000-0500",
    "modifiedDate": "2026-12-08T02:14:00.000-0500", "paidDate": "2026-12-08T02:14:00.000-0500",
    "closedDate": "2026-12-08T02:14:00.000-0500", "promisedDate": null,
    "deletedDate": "1970-01-01T00:00:00.000+0000", "deleted": false,
    "voided": false, "voidDate": null, "voidBusinessDate": null,
    "businessDate": 20261207, "source": "In Store", "createdInTestMode": false, "approvalStatus": "APPROVED",
    "diningOption": { "guid": "bbbbbbbb-0000-4000-8000-000000000001", "entityType": "DiningOption", "externalId": null },
    "revenueCenter": null, "server": { "guid": "cccccccc-0000-4000-8000-000000000001", "entityType": "RestaurantUser", "externalId": null },
    "numberOfGuests": 1, "displayNumber": "41",
    "checks": [
      {
        "guid": "dddddddd-0000-4000-8000-000000000001", "entityType": "Check", "externalId": null, "displayNumber": "41",
        "tabName": "Rounds close-out", "openedDate": "2026-12-08T02:10:00.000-0500", "paidDate": "2026-12-08T02:14:00.000-0500",
        "closedDate": "2026-12-08T02:14:00.000-0500", "modifiedDate": "2026-12-08T02:14:00.000-0500",
        "deleted": false, "deletedDate": "1970-01-01T00:00:00.000+0000",
        "voided": false, "voidDate": null, "voidBusinessDate": null, "taxExempt": false,
        "paymentStatus": "CLOSED",
        "amount": 28.0, "taxAmount": 1.96, "totalAmount": 34.96,
        "appliedDiscounts": [], "appliedServiceCharges": [], "refundDetails": [],
        "selections": [
          {
            "guid": "eeeeeeee-0000-4000-8000-000000000001", "entityType": "MenuItemSelection", "externalId": null,
            "item": { "guid": "44444444-0000-4000-8000-000000000001", "entityType": "MenuItem", "multiLocationId": "100000000003", "externalId": null },
            "itemGroup": { "guid": "33333333-0000-4000-8000-000000000001", "entityType": "MenuGroup", "externalId": null },
            "displayName": "Negroni", "selectionType": "NONE", "quantity": 2, "unitOfMeasure": "NONE",
            "receiptLinePrice": 14.0, "preDiscountPrice": 28.0, "price": 28.0, "tax": 1.96, "taxInclusion": "NOT_INCLUDED",
            "appliedTaxes": [ { "guid": "ffffffff-0000-4000-8000-000000000001", "entityType": "AppliedTaxRate",
                                "taxRate": { "guid": "66666666-0000-4000-8000-000000000001", "entityType": "TaxRate" },
                                "name": "MA Meals Tax", "rate": 0.07, "taxAmount": 1.96, "type": "PERCENT" } ],
            "appliedDiscounts": [], "modifiers": [], "voided": false, "voidDate": null, "voidBusinessDate": null, "voidReason": null,
            "refundDetails": null, "deferred": false, "fulfillmentStatus": "SENT", "seatNumber": -1
          },
          {
            "guid": "eeeeeeee-0000-4000-8000-000000000002", "entityType": "MenuItemSelection", "externalId": null,
            "item": { "guid": "44444444-0000-4000-8000-000000000009", "entityType": "MenuItem", "multiLocationId": "100000000009", "externalId": null },
            "itemGroup": { "guid": "33333333-0000-4000-8000-000000000002", "entityType": "MenuGroup", "externalId": null },
            "displayName": "Athletic IPA", "selectionType": "NONE", "quantity": 1, "unitOfMeasure": "NONE",
            "receiptLinePrice": 8.0, "preDiscountPrice": 8.0, "price": 8.0, "tax": 0.0, "taxInclusion": "NOT_INCLUDED",
            "appliedTaxes": [], "appliedDiscounts": [], "modifiers": [],
            "voided": true, "voidDate": "2026-12-08T02:12:00.000-0500", "voidBusinessDate": 20261207,
            "voidReason": { "guid": "12121212-0000-4000-8000-000000000001", "entityType": "VoidReason", "externalId": null },
            "refundDetails": null, "deferred": false
          }
        ],
        "payments": [
          {
            "guid": "13131313-0000-4000-8000-000000000001", "entityType": "OrderPayment", "externalId": null,
            "orderGuid": "aaaaaaaa-0000-4000-8000-000000000001", "checkGuid": "dddddddd-0000-4000-8000-000000000001",
            "type": "OTHER",
            "otherPayment": { "guid": "14141414-0000-4000-8000-000000000001", "entityType": "AlternatePaymentType", "externalId": null },
            "amount": 29.96, "tipAmount": 5.0, "amountTendered": 29.96,
            "paidDate": "2026-12-08T02:14:00.000-0500", "paidBusinessDate": 20261207,
            "paymentStatus": "CAPTURED",
            "refundStatus": "NONE", "refund": null, "voidInfo": null,
            "cardEntryMode": null, "cardType": null, "last4Digits": null, "originalProcessingFee": null,
            "server": null, "cashDrawer": null, "houseAccount": null, "mcaRepaymentAmount": null
          }
        ]
      }
    ]
  },
  {
    "guid": "aaaaaaaa-0000-4000-8000-000000000002", "entityType": "Order", "externalId": null,
    "openedDate": "2026-12-07T23:00:00.000-0500", "modifiedDate": "2026-12-08T01:30:00.000-0500",
    "deletedDate": "1970-01-01T00:00:00.000+0000", "deleted": false, "voided": false, "voidBusinessDate": null,
    "businessDate": 20261207, "source": "In Store",
    "checks": [
      {
        "guid": "dddddddd-0000-4000-8000-000000000002", "entityType": "Check", "externalId": null,
        "deleted": false, "voided": false, "paymentStatus": "CLOSED", "taxExempt": false,
        "amount": 14.0, "taxAmount": 0.98, "totalAmount": 14.98,
        "appliedDiscounts": [], "appliedServiceCharges": [], "refundDetails": [],
        "selections": [
          {
            "guid": "eeeeeeee-0000-4000-8000-000000000003", "entityType": "MenuItemSelection",
            "item": { "guid": "44444444-0000-4000-8000-000000000001", "entityType": "MenuItem", "multiLocationId": "100000000003" },
            "displayName": "Negroni", "selectionType": "NONE", "quantity": 1, "receiptLinePrice": 14.0,
            "preDiscountPrice": 14.0, "price": 14.0, "tax": 0.98, "voided": false,
            "refundDetails": { "refundAmount": 14.0, "taxRefundAmount": 0.98, "tipRefundAmount": 0.0,
                               "refundTransaction": { "guid": "15151515-0000-4000-8000-000000000001", "entityType": "RefundTransaction" },
                               "refundBusinessDate": 20261207, "refundDate": "2026-12-08T01:30:00.000-0500", "openAmountRefund": null }
          }
        ],
        "payments": [
          {
            "guid": "13131313-0000-4000-8000-000000000002", "entityType": "OrderPayment",
            "orderGuid": "aaaaaaaa-0000-4000-8000-000000000002", "checkGuid": "dddddddd-0000-4000-8000-000000000002",
            "type": "OTHER",
            "otherPayment": { "guid": "14141414-0000-4000-8000-000000000001", "entityType": "AlternatePaymentType", "externalId": null },
            "amount": 14.98, "tipAmount": 0.0, "amountTendered": 14.98,
            "paidDate": "2026-12-07T23:05:00.000-0500", "paidBusinessDate": 20261207,
            "paymentStatus": "CAPTURED",
            "refundStatus": "FULL",
            "refund": { "refundAmount": 14.98, "tipRefundAmount": 0.0, "refundDate": "2026-12-08T01:30:00.000-0500",
                        "refundBusinessDate": 20261207,
                        "refundTransaction": { "guid": "15151515-0000-4000-8000-000000000001", "entityType": "RefundTransaction" } },
            "voidInfo": null
          }
        ]
      }
    ]
  }
]
```
In the Order A check, `totalAmount` = `amount` + `taxAmount` + tip = 28.00 + 1.96 + 5.00 = 34.96, and the payment `amount` (29.96) excludes the tip. UNCONFIRMED parts:
- The voided selection's `tax: 0.0` and continued `price`.
- `paymentStatus: "CAPTURED"` on an OTHER payment. It is taken from the spec's own example.
- How `refund.refundAmount` splits between tax and pre-tax amounts.

### 10.5 Restaurant: `GET /restaurants/v1/restaurants/11111111-1111-4111-8111-111111111111`
```json
{
  "guid": "11111111-1111-4111-8111-111111111111",
  "general": {
    "name": "Example Bar", "locationName": "Main", "locationCode": "", "description": "",
    "timeZone": "America/New_York", "closeoutHour": 4,
    "managementGroupGuid": "16161616-0000-4000-8000-000000000001", "currencyCode": "USD",
    "firstBusinessDate": 20240101, "archived": false
  },
  "urls": { "website": null, "facebook": null, "twitter": null, "orderOnline": null, "purchaseGiftCard": null, "checkGiftCard": null },
  "location": { "city": "Boston", "stateCode": "MA", "zipCode": "02215", "country": "US" },
  "schedules": null, "delivery": null, "onlineOrdering": null, "prepTimes": null
}
```

### 10.6 Alternate payment types: `GET /config/v2/alternatePaymentTypes`
```json
[
  { "guid": "14141414-0000-4000-8000-000000000001", "entityType": "AlternatePaymentType", "externalId": null, "name": "Rounds" },
  { "guid": "14141414-0000-4000-8000-000000000002", "entityType": "AlternatePaymentType", "externalId": null, "name": "Gift Certificate" }
]
```
There is no `Toast-Next-Page-Token` header, so this is the last page.

### 10.7 Tax rates: `GET /config/v2/taxRates`
```json
[
  { "guid": "66666666-0000-4000-8000-000000000001", "entityType": "TaxRate", "name": "MA Meals Tax", "isDefault": true,
    "rate": 0.07, "type": "PERCENT", "roundingType": "HALF_UP", "taxTable": [], "conditionalTaxRates": [] },
  { "guid": "66666666-0000-4000-8000-000000000002", "entityType": "TaxRate", "name": "No tax", "isDefault": false,
    "rate": null, "type": "NONE", "roundingType": null, "taxTable": [], "conditionalTaxRates": [] }
]
```

---

## 11. What we can only confirm on the bar's account (pilot step one)

Run these read-only steps once with the owner present.
1. Copy the **API Access URL** from the Credentials page. Confirm its exact form: host only, or host plus path.
2. Make one login. Record `expiresIn`. Confirm that one token serves a whole session.
3. Make one call each to `/menus/v2/metadata`, `/menus/v2/menus`, `/restaurants/v1/restaurants/{guid}`, `/config/v2/alternatePaymentTypes` and `/config/v2/taxRates`.
   - Confirm `config:read` and `restaurants:read` are granted. This answers PROJECT_STATUS open question 3.
   - Confirm the tax `rate` unit.
4. Ring a test close-out check paid by the "Rounds" Other payment, with a tip. Then void a selection, read `ordersBulk`, and compare it field by field with fixture 10.4. This answers open questions 1 and 4, and the `totalAmount`-includes-tip point.
   - **Then void the whole check in Toast** and read again to learn the OTHER-payment void shape.
   - Toast has a restaurant "test mode", and orders show `createdInTestMode`. Using it for the test check is **UNCONFIRMED** as safe for reporting; decide with the owner.
5. Check the "Rounds" Other payment option in Toast Web:
   - **Tips Enabled** = Yes
   - **Treat as Discount** = No
   - **Tax Exempt** = No
   - **Allow Paid Check Status** = No, unless deliberately chosen

   Toast's API does not expose these flags.

---

## Sources

- Toast OpenAPI downloads (exact field names):
  - https://doc.toasttab.com/toast-api-specifications/toast-authentication-api.yaml
  - https://doc.toasttab.com/toast-api-specifications/toast-menus-api.yaml
  - https://doc.toasttab.com/toast-api-specifications/toast-menus-api-v3.yaml
  - https://doc.toasttab.com/toast-api-specifications/toast-orders-api.yaml
  - https://doc.toasttab.com/toast-api-specifications/toast-restaurants-api.yaml
  - https://doc.toasttab.com/toast-api-specifications/toast-config-api.yaml
- Rendered reference: https://doc.toasttab.com/openapi/orders/operation/ordersBulkGet/
- Authentication and restaurant access: https://doc.toasttab.com/doc/devguide/authentication.html
- Refreshing authentication tokens: https://doc.toasttab.com/doc/devguide/apiAuthTokenRefresh.html
- Authentication rate limit: https://doc.toasttab.com/doc/devguide/apiAuthenticationRateLimit.html
- Rate limiting: https://doc.toasttab.com/doc/devguide/apiRateLimiting.html
- Environments (custom integrations): https://doc.toasttab.com/doc/devguide/apiEnvironmentsCustomIntegrations.html
- Environments (partners): https://doc.toasttab.com/doc/devguide/apiEnvironments.html
- Standard API access overview: https://doc.toasttab.com/doc/devguide/devApiAccessUserGuide.html
- Standard API access scopes: https://doc.toasttab.com/doc/devguide/devApiAccessScopes.html
- Standard API access credentials: https://doc.toasttab.com/doc/devguide/devApiAccessCredentials.html
- Standard API access FAQs: https://doc.toasttab.com/doc/devguide/devApiAccessFAQs.html
- Paginating response data: https://doc.toasttab.com/doc/devguide/apiResponseDataPagination.html
- Getting multiple orders: https://doc.toasttab.com/doc/devguide/apiOrdersGetDetailedInfoAboutMultipleOrders.html
- Comparing menus API V2 and V3: https://doc.toasttab.com/doc/devguide/apiComparingMenusAPIV2AndV3.html
- Responses and errors: https://doc.toasttab.com/doc/devguide/apiResponsesAndErrors.html
- Toast support, Other payment options: https://support.toasttab.com/en/article/Setting-Up-Other-Payment-Options
- Not readable by automated fetch (HTTP 403); content taken from the specs instead:
  - https://doc.toasttab.com/doc/devguide/apiRestaurantBusinessDate.html
  - https://doc.toasttab.com/doc/devguide/apiDatesAndTimestamps.html
- Third party, **not** authoritative, cited only for the UNCONFIRMED hostnames:
  - https://github.com/api-evangelist/toast-tab (`ws-api.toasttab.com`)
  - https://pypi.org/project/toastapi/1.0.7/ (`ws-sandbox-api.eng.toasttab.com`)
