# Spiffy API - Gotchas and Common Patterns

**Source:** iDD project session, 2026-05-12 (querying products, checkouts, and orders for the Institute of Digital Dentistry course catalog)
**Audience:** Future Claude sessions using this plugin, plugin maintainer, anyone integrating Spiffy from outside the Spiffy admin UI

This doc captures friction points that weren't obvious from the public API docs at https://developers.spiffy.co/api during the iDD session, plus common-operation patterns that should have been documented but had to be discovered. The goal is to save the next person from re-discovering the same things.

---

## Part 1 - Gotchas (non-obvious behaviour)

### 1.1 Base URL is not explicit in the auth docs

The authentication page at https://developers.spiffy.co/api/getting-started/authentication references `https://api.spiffy.co/oauth/token` and `https://app.spiffy.co/oauth/authorize` for OAuth, but does not explicitly state "the base URL for all API calls is `https://api.spiffy.co`." The first time someone integrates, they have to infer this. The Products endpoint page DOES say `Base URL: https://api.spiffy.co` but you only find that after navigating into a specific resource page.

**Fix idea:** Put the base URL prominently on the Getting Started / Authentication page.

### 1.2 Mixed API versions - /v2/products but /v1/checkouts

The Products list lives at `/v2/products`. Checkouts live at `/v1/checkouts`. There is no `/v2/checkouts` endpoint at the time of this writing - `GET /v2/checkouts` returns 404 with an HTML body (`Cannot GET /v2/checkouts`). This is not documented anywhere we could find.

The `/v2/products/{id}` response DOES nest a `checkouts` array on each product, but that only shows the checkouts attached to that product - it does NOT surface v1 checkouts that exist without a product wrapper (see 1.5 below).

**Workaround:** Always hit `/v1/checkouts` for the full checkout list. Don't trust the `/api` index page that lists resources (Customers, Orders, Products, Subscriptions, etc.) - "Checkouts" is not listed there even though it's a primary commerce concept.

### 1.3 /v2/products/counts returns misleading data

Calling `GET /v2/products/counts` on an account with 26 active products returned:

```json
{"subscription_product_count": 1, "onetime_product_count": 1}
```

Total of 2, when the actual count was 26. The list endpoint (`/v2/products?page=1&page_size=50`) returned the correct 26.

We don't know whether `counts` is buggy, cached, or returns a specific subset (e.g., "only products created in the last N days"). Either way, **do not trust `/v2/products/counts` for accurate inventory totals.** Use the list endpoint's `pagination.total_count`.

### 1.4 No GET /v1/checkouts/{id} for individual detail

Both `GET /v1/checkouts/{id}` and `GET /v2/checkouts/{id}` return 404. The only way to get detail on a single checkout is to find it via either:

- `GET /v1/checkouts` (returns id + status + name + url_slug for ALL checkouts) - but no pricing, no associated product
- `GET /v2/products/{id}` (returns nested `checkouts` array with checkout_id + internal_name + amount) - but only for checkouts attached to that product

This means you can't enrich a single checkout-by-id with more info on demand. Workflow forces you to pull the full list + match by id.

### 1.5 Checkouts can exist WITHOUT a product wrapper

Spiffy's v1 model allowed checkouts to exist standalone. The v2 model introduced products as a wrapper for standardised reporting + bump orders + add-ons + upsells. But v1 checkouts persist.

**Example from iDD:** the checkout `mastering-exocad-course-spanish` (id 27442) is an active paid commerce surface with no Spiffy product. The amount and frequency are configured on the checkout itself, not via a product's options/prices.

**Implication:** Always treat the CHECKOUT id as the canonical identifier for a commerce surface, not the product id. A product can exist without a checkout (delivery-only for grandfathered subscribers); a checkout can exist without a product (v1 pattern).

### 1.6 Checkout `status: "active"` is necessary but not sufficient for "publicly sold"

`/v1/checkouts` returns a `status` field with values `active`, `expired`, or `deleted`. But `active` only means "the checkout record exists and isn't soft-deleted in admin." It does NOT mean:

- The checkout is purchasable by the public (a team member may have disabled the buy button via a different mechanism)
- The product is in the current public funnel (no sales page may link to it)
- The product is being actively promoted

**Example from iDD:** the iDD Premium Membership checkout (id 8513) was `status: "active"` for several hours despite being functionally disabled - the team had stopped linking to it from anywhere but the API still showed it as active. Only after we asked the team to disable it explicitly did `status` flip to `expired`.

**The real "publicly sold" signal is:** at least one active checkout PLUS a main-site sales page that links to that checkout. Active checkout alone = "purchasable if URL shared directly," which is different from "in the public funnel."

This distinction is not captured by any single Spiffy API field. Cross-reference with the merchant's main website to be confident.

### 1.7 Product `is_active: true` is independent of checkout state

A product can have `is_active: true` even if all its checkouts are expired or deleted. This is intentional - it lets merchants keep a product in the catalogue for grandfathered subscription delivery + renewals while disabling new sales.

**Example from iDD:** iDD Premium Membership (product id 3771) had `is_active: true` (still delivering to existing subscribers) but its only checkout (8513) was disabled (no new sales). Treating `is_active: true` as "currently sold" would be wrong.

**Implication:** Don't infer "currently sold" from product state alone. Always check the associated checkout(s).

### 1.8 Pagination shape varies between v1 and v2

`/v2/products` returns:

```json
{
  "data": [...],
  "pagination": {
    "page": 1,
    "page_size": 50,
    "total_count": 26,
    "total_pages": 1,
    "has_more": false
  }
}
```

`/v1/checkouts` returns:

```json
{
  "count": 94,
  "page": 1,
  "checkouts": [...]
}
```

Note: different keys (`data` vs `checkouts`, `pagination.total_count` vs top-level `count`, no `has_more` flag on v1). Pagination logic must be branched per endpoint. The v1 endpoint requires fetching until you've accumulated >= `count` items.

### 1.9 Price location is deeply nested

For a product with options (most have at least one), the price isn't on the product itself. It's at:

```
product.options[0].prices[0].amount  // integer, in cents
```

Plus there's a checkout-level `amount` that may differ (e.g., if the checkout offers a discount or bundle override).

**Implication:** When fetching pricing, ALWAYS use the product detail endpoint (`GET /v2/products/{id}`) - the list endpoint doesn't include the nested options/prices. And remember the value is in cents, not dollars.

### 1.10 Currency field implies multi-currency but accounts are typically single-currency

The product and price records have a `currency` field. iDD's account was confirmed USD-only globally by Julian. Multi-currency support may be supported per account but isn't documented as universal - check with the merchant before assuming.

### 1.11 No documented programmatic way to disable/expire a checkout

We could not find an endpoint to programmatically change a checkout's status. The Products API supports `PUT /v2/products/{id}` to modify product settings, but no equivalent `PATCH /v1/checkouts/{id}` is documented and our attempts to GET `/v1/checkouts/{id}` returned 404.

Practical implication: cleaning up stale checkouts requires the merchant to manually click through the Spiffy admin UI per checkout. For a merchant with dozens of -em variants to disable, this is painful.

**Feature request:** programmatic checkout state management (or at minimum, document why it isn't exposed if there's an intentional reason).

### 1.12 The `/api` resource index is incomplete

https://developers.spiffy.co/api lists: Customers, Orders, Products, Subscriptions, Payments, Paymentplans, Promos, Affiliates.

It does NOT list Checkouts. But /v1/checkouts is a primary endpoint. Easy to miss.

---

## Part 2 - Common operations (with example commands)

All examples use `${SPIFFY_API_KEY}` from environment. Bearer auth.

### 2.1 List all active products with pagination

```bash
curl -s -H "Authorization: Bearer ${SPIFFY_API_KEY}" \
  "https://api.spiffy.co/v2/products?page=1&page_size=50" | jq '.data[] | {id, name, is_active, is_subscription}'
```

For >50 products, loop with `page=2`, `page=3`, etc. until `pagination.has_more` is false.

### 2.2 Enrich a single product with options, prices, checkouts

```bash
curl -s -H "Authorization: Bearer ${SPIFFY_API_KEY}" \
  "https://api.spiffy.co/v2/products/8579" | jq
```

Returns full detail including `options[].prices[]` (the amounts in cents) and `checkouts[]` (the checkouts attached to this product).

### 2.3 List all checkouts (active + expired + deleted)

```bash
curl -s -H "Authorization: Bearer ${SPIFFY_API_KEY}" \
  "https://api.spiffy.co/v1/checkouts?page=1" | jq '.checkouts[] | {id, status, name, url_slug}'
```

The default response is up to 50 per page. With ~100 checkouts iterate `page=1, page=2, ...` until accumulated count >= `count` field.

### 2.4 Filter to active checkouts only (client-side, no server-side filter found)

```bash
curl -s -H "Authorization: Bearer ${SPIFFY_API_KEY}" \
  "https://api.spiffy.co/v1/checkouts?page=1" \
  | jq '.checkouts[] | select(.status == "active")'
```

The API doesn't appear to support a `?status=active` query parameter - we tried `/v2/checkouts?is_active=true` and similar variants and they all 404'd. So filter client-side.

### 2.5 Count checkouts by status

```bash
curl -s -H "Authorization: Bearer ${SPIFFY_API_KEY}" \
  "https://api.spiffy.co/v1/checkouts?page=1" \
  | jq '.checkouts | group_by(.status) | map({status: .[0].status, count: length})'
```

Useful for a quick health check: "how many of my checkouts are still active vs expired vs deleted?"

### 2.6 List recent orders (to see what's actually selling)

```bash
curl -s -H "Authorization: Bearer ${SPIFFY_API_KEY}" \
  "https://api.spiffy.co/v2/orders?limit=10" | jq '.data[] | {id, customer_id, display_total, currency, created_at}'
```

`display_total` is in cents. Divide by 100 to get dollars.

### 2.7 Buyer-facing URL pattern

The merchant subdomain (not the API host) serves the checkout pages. Format:

```
https://{merchant-subdomain}.spiffy.co/checkout/{url_slug}
```

For iDD: `https://instituteofdigitaldentistry.spiffy.co/checkout/cerec-same-day-excellence`

The `url_slug` field on each checkout is the only path component you need. The merchant subdomain is typically constant per account.

### 2.8 Identify "currently publicly sold" vs "active in admin"

The Spiffy API alone cannot answer this - it only knows the admin-side state. To determine if a product is currently publicly sold:

1. Pull checkouts via `/v1/checkouts?status=active` (client-filter)
2. Cross-reference each active checkout's `url_slug` against the merchant's main-website sales pages
3. A checkout is "publicly sold" only if at least one main-site sales page links to its buyer URL

The iDD project codified this as `is_publicly_sold = has_sales_page AND active_checkout_exists`. See the iDD course registry (`output/index/idd-course-registry.json` in the iDD repo) for the pattern note `sales_page_is_canonical_commerce_surface`.

### 2.9 Spot orphan products (active product, no active checkouts)

These are products that may be in "grandfathered subscription delivery" mode - still serving existing customers but no new sales possible.

```bash
# Pseudocode: pull both lists, find products whose checkouts are all non-active
products=$(curl ... /v2/products)
checkouts=$(curl ... /v1/checkouts)
# For each product, check if its product detail's checkouts[] array contains
# any with status == active in the /v1/checkouts list
```

For iDD this surfaced Premium Membership and (initially) Mastering Medit Level 1 as products with no purchase pathways but still active in catalogue.

---

## Part 3 - Schema notes

### Field cheat sheet for the resources we used

**Product (`/v2/products`)**

| Field | Type | Notes |
|---|---|---|
| `id` | int | Stable identifier |
| `account_id` | int | Constant per merchant account |
| `name` | string | Display name |
| `is_active` | bool | Catalogue state (NOT "currently sold"; see 1.7) |
| `is_subscription` | bool | True for recurring products |
| `use_options` | bool | True if multiple options (tier/variant), false for simple one-price products |
| `is_taxable` | bool | Affects checkout calculations |
| `stripe_product_id` | string\|null | Optional Stripe linkage |
| `created_at`, `updated_at` | ISO timestamp | Standard |
| `options[]` | array | Each option has `prices[]` |
| `options[].prices[].amount` | int | **In cents** |
| `options[].prices[].currency` | string | E.g. "usd" |
| `options[].prices[].frequency` | string\|null | "month" / "year" for subscriptions; null for one-time |
| `checkouts[]` | array | Checkouts attached to this product (may be empty) |
| `checkouts[].checkout_id` | int | Cross-reference with /v1/checkouts |
| `checkouts[].amount` | int | In cents |

**Checkout (`/v1/checkouts`)**

| Field | Type | Notes |
|---|---|---|
| `id` | int | Stable identifier |
| `status` | enum | `active`, `expired`, or `deleted`. NOT a purchasability signal (see 1.6) |
| `name` | string | Display name |
| `url_slug` | string | The path component for the buyer URL |

The list endpoint returns only these 4 fields. The detail endpoint (per-id) does not exist (see 1.4).

**Order (`/v2/orders`)**

| Field | Type | Notes |
|---|---|---|
| `id` | int | Stable identifier |
| `customer_id` | int | Cross-reference with Customers |
| `checkout_publish_id` | int | Maps to the checkout that produced this order |
| `display_total` | int | **In cents** |
| `currency` | string | E.g. "usd" |
| `shipping_country` | string\|null | If physical product |
| `url_token` | UUID | Order-specific token (e.g. for receipts) |

---

## Part 4 - Documentation improvement opportunities

If the Spiffy team is open to docs PRs:

1. Put the API base URL prominently on the Getting Started page (currently buried in resource-specific pages)
2. Add a "Checkouts" section to the `/api` resource index (currently missing)
3. Document the v1/v2 split explicitly: which endpoints are v1 vs v2 and why
4. Clarify what `status: "active"` on a checkout means in terms of purchasability (this is the single biggest source of confusion)
5. Document the product/checkout independence model and the "checkout without product" v1 pattern
6. Fix or remove `/v2/products/counts` (currently returns misleading counts; we don't know if it's a bug or an intentional subset)
7. Add per-checkout detail endpoint OR document that the only way to get checkout detail is via product nesting
8. Document programmatic checkout state management if it exists, or formally state it doesn't (so integrators don't keep looking)
9. Add a "publicly sold vs purchasable" guidance section - integrators will keep getting this wrong otherwise

---

## Part 5 - iDD-specific context (for the iDD-Spiffy integration only)

These are conventions specific to the iDD account that other accounts won't share, but they're documented here because they affected this session's interpretation:

- **One global Spiffy account.** No per-region accounts. USD only.
- **`-em` suffix in checkout URL slugs** = "Emerging Markets" - a now-discontinued reduced-price program based on country of residence. Being made inactive across the board (8 -em variants disabled 2026-05-12).
- **Sales-page-is-canonical principle.** A product is "publicly sold" only if a main-site sales page links to an active checkout. The iDD course registry encodes this as `is_publicly_sold` (boolean) derived from `has_sales_page AND active_checkout_exists`.
- **Legacy products keep their product record active.** iDD Premium Membership is `is_active: true` indefinitely for grandfathered subscribers, but all its checkouts are disabled. Don't infer "currently sold" from product state alone.
- **Spiffy checkout admin URL pattern.** Buyer URLs at `https://instituteofdigitaldentistry.spiffy.co/checkout/{url_slug}`.

---

## Part 6 - Useful patterns developed during this session

These were built on top of the API for the iDD project and may be useful as plugin features or skills:

### "Active commerce surface" enumeration

Pull `/v2/products` + `/v2/products/{id}` (with detail) + `/v1/checkouts`, then derive:

- All active products + their primary checkout id + price
- Orphan products (active, no active checkouts)
- Orphan checkouts (active, no product wrapper - v1 pattern)
- Checkouts marked active but disabled in practice (cross-reference with merchant website)

Implementation reference: `pull-spiffy-checkouts.py` in the iDD repo.

### Checkout status snapshot

For a quick "is anything stale?" check:

- `active` count - should match the merchant's expected "currently selling" list
- `expired` count - normal accumulation over time as products are retired
- `deleted` count - one-off cleanup events
- Active checkouts whose URL slugs contain `-em` or other internal markers - candidates for cleanup

### Recent-orders sanity check

`/v2/orders?limit=20` confirms that the active checkouts are actually receiving orders. Useful as a smoke test after disabling stale checkouts to verify you didn't kill an active funnel.

---

## Closing note for the next session

If you're using this plugin and the API behaviour doesn't match what's documented here, two things to check first:

1. Has Spiffy added a `/v2/checkouts` endpoint? (At time of writing, they hadn't.)
2. Has the `status` semantic for checkouts been clarified? (At time of writing, "active" meant "exists in admin," not "purchasable.")

If both still hold, the patterns above should still apply.

---

## Part 7 - Findings from the smoke-test session (2026-05-13)

These structural quirks surfaced during a live-API smoke test of the plugin. The original session (Parts 1 to 6, 2026-05-12) did not exercise these paths, so the gotchas there are correct but incomplete. Treat Parts 1 to 6 as operational gotchas and Part 7 as structural gotchas.

### 7.1 /v2/account does not exist. Use /v1/account.

The plugin's startup health check and the `account_get` tool initially called `GET /v2/account`. This returns 404 with an HTML body (`Cannot GET /v2/account`). The correct endpoint is `GET /v1/account`. Real response shape:

```json
{
  "account_id": 1008,
  "account_name": "Institute of Digital Dentistry",
  "user_id": 1261,
  "user_email": "...",
  "user_name": "..."
}
```

Notable. The v1 account response is FLAT. It does NOT use the `{data: {...}}` wrapper that v2 single-resource responses do. Field names also differ from a typical v2 resource (`account_name` not `name`, `user_email` not `email`).

Fixed in the plugin via the bug-fix commit that landed alongside this addendum.

### 7.2 All v2 single-resource GETs wrap the resource in `{data: {...}}`

Discovered by probing `/v2/products/{id}`, `/v2/orders/{id}`, `/v2/customers/{id}`, `/v2/subscriptions/{id}` against live data. Every one returns:

```json
{"data": {<the actual resource>}}
```

Same wrapper convention as the list endpoints (where `data` is the array), just with an object inside. The plugin's `_get` tools pass the response through unchanged, so the LLM consumes the wrapper and reads `data` accordingly. The bug surfaced only where the plugin's own code reached into the response, specifically `subscription_billing_schedule`, which projected fields directly off the top level without unwrapping. Fixed in the same commit.

### 7.3 Pagination metadata lives at `meta.pagination`, not top-level `pagination`

The shape Part 1 (gotcha 1.8) of this doc described, and the shape the local OpenAPI spec describes, was `{data: [...], pagination: {...}}` at the top level. Both are wrong against the live API. Real shape:

```json
{
  "data": [...],
  "meta": {
    "pagination": {
      "page": 1,
      "page_size": 50,
      "total_count": 4452,
      "total_pages": 89,
      "has_more": true
    }
  }
}
```

So `meta.pagination.has_more`, not `pagination.has_more`. Same for `total_count`, `page_size`, etc. Plugin tool descriptions and skill files updated accordingly.

### 7.4 Subscriptions have no `price` field, flat or nested

The subscription resource (after unwrapping `data`) has these top-level fields. Highlighting what's MISSING.

- Has. `id, status, next_payment_at, canceled_at, unpaid_at, trial_days, product_option_price_id, order_id, stripe_subscription_id, current_payment_status, retry_schedule, payment_ids`.

- Does NOT have. `price, options, next_billing_date, current_period_start, current_period_end`.

To resolve a subscription to a dollar amount you must follow `product_option_price_id` to the associated product (call `product_get` and walk `options[].prices[].amount`). There is no shortcut field on the subscription itself.

Gotcha 1.9 (price in cents at `options[].prices[].amount`) still applies on PRODUCTS. On subscriptions it does not, because the subscription record only carries the price-id reference.

The `subscription_billing_schedule` tool now correctly returns `next_payment_at` (the actual field name) and `product_option_price_id` so the caller can resolve the price via a follow-up `product_get` if needed.

### 7.5 .env.example documented an outdated key format

The example showed `sk_live_your_key_here` as the format. Real Spiffy API keys are 64-character bare hex strings, no `sk_live_` prefix. Cosmetic but misleading. Fixed.

### 7.6 Mock-driven tests masked all of the above

All 44 plugin unit tests passed (and continue to pass) with the bugs in 7.1, 7.2, 7.3 present, because the test mocks were authored to match the OpenAPI's documented shape rather than the live API's actual shape. The original "Task 27 smoke verification" was apparently mock-driven too.

The plugin now ships a live-API smoke at `mcp/scripts/smoke.ts`, runnable via `npm run smoke` from the `mcp/` directory. It is read-only (forces `SPIFFY_DRY_RUN=1`), loads `SPIFFY_API_KEY` from the repo-root `.env`, exits non-zero on any failure, and covers.

- Regression guards for Bugs A, B, C (Parts 7.1, 7.2, 7.3 of this doc).

- An end-to-end check on the `checkout_list` tool plus its client-side status filter.

- Sanity checks that gotchas 1.2 (`/v2/checkouts` 404) and 1.3 (`/v2/products/counts` misreports) still apply, so the smoke surfaces an INFO row if Spiffy ever fixes them.

Run it before each release. If Spiffy offers sandbox keys, wire it into CI.

## Part 8 - Findings from the iDD educator-payout June 2026 audit (2026-07-10)

Discovered while attributing real June 2026 payments in the educator-payout engine (`~/code/idd-world/educator-payouts`). All verified against the live API on account 1008.

### 8.1 Order line items nest the real products in modifier_items (undocumented)

Newer checkout layouts (the "product system" ones) return `detail.line_items` as zero-amount HEADER rows ("Mastering exocad Online Course" amount 0, "Addon Offer" amount 0) whose real purchased products live one level down in each line's `modifier_items[]` - with the actual `total`/`subtotal`, `product_option_id`, `product_option_price_id`, `product_name`, and `block_type` (`inputCheckbox` for the main product, `addonItem` for bumps, `basicSubscription` for memberships). `modifier_items` appears NOWHERE in `spiffy-openapi.json` (0 hits). Invariant verified across all 60 June orders: sum(parent amounts) + sum(modifier totals) == `detail.total`. Older flat orders are unchanged (single line with the full amount, empty modifier_items).

### 8.2 Modifier names are trustworthy; flat line names are not

A flat line's `name` is stale on real orders (a PSTS order's line reads "CEREC Masterclass Bundle"). A modifier's `product_name`/`name` is the block label of what was actually bought and stays correct even after the checkout item is replaced. Corollary: editing a checkout (connecting a real product to a line-item block) RETIRES the old `product_option_price_id` - it disappears from the checkout's `items[]` entirely, so historical orders referencing it can no longer be resolved through any checkout lookup; the modifier label is the only remaining identifier.

### 8.3 New-layout orders hide the discount and the promo code

For those same orders, `detail.discount_amount` is 0 even when a promo applied, and the order body carries only `promo_id` (no `promo_code` string). The real discount is `detail.total - display_total` (guard: only when positive and a promo_id exists - fully refunded orders have `detail.total` 0). `GET /v2/promos/{id}` resolves the code.

### 8.4 Rolled-back checkout attempts look like orders

A failed/reversed checkout has `is_rollback: true`, `completed_at: null`, `payment_status: "pending"`, and $0 payments. Do NOT use `completed_at` to detect them - legitimate in-progress payment-plan orders also have `completed_at: null`. `is_rollback` is the only clean signal.

### 8.5 GET /v2/customers/{id} works (v1-style path 404s)

`/customers/{id}` returns 404; `/v2/customers/{id}` returns `{data: {email, name_first, name_last, company_name}}`.

### 8.6 Wise batch CSV context (not a Spiffy gotcha, recorded for the payout pipeline)

Wise's batch-payment template expects `amountCurrency` to be the literal keyword `source` or `target` (which side's currency the amount column is denominated in), not a currency code.

### 8.7 The Reports product-sales export is incomplete for line-item-era checkouts

The dashboard "Last Month Product Sales" export only covers orders whose checkouts are connected to the product system; orders sold through unretrofitted line-item checkouts (e.g. Ultimate All-On-X before 2026-07-10) are absent entirely. Not a reliable reconciliation ground truth for mixed-era months.

## Part 9 - Findings from the r85 catch-up session (2026-08-22)

Discovered while adding the v2 analytics, reports, magic-link, and events surfaces to the plugin (v0.3.0). All verified against the live API on account 1008.

### 9.1 The OpenAPI spec lives at api.spiffy.co/openapi.json, not on the docs site

`https://api.spiffy.co/openapi.json` serves the current machine-readable spec (200). None of the obvious URLs on `developers.spiffy.co` serve a spec file (all 404). As of r85 the spec declares OpenAPI 3.0.3 (the copy this repo carried before was 3.1.0), has 110 paths / 154 operations, and has normalized away the trailing slashes the old spec used (`/v2/orders/` is now `/v2/orders`; the live API accepts both forms, so existing plugin tools that call the slash form still work). Refresh recipe: download that URL, pretty-print with 2-space indent, replace `spiffy-openapi.json` wholesale, then diff PATH SETS (not lines) to find real changes.

### 9.2 /v2/checkouts now EXISTS live, but is undocumented and counts differently than /v1/checkouts

Gotcha 1.2 is partially obsolete. As of r85, `GET /v2/checkouts` returns 200 with the standard v2 envelope (`{data: [...], meta: {pagination}}`) and a RICH per-checkout shape that v1 never exposed: `url_slug`, `internal_name`, `offer_name`, `offer_description`, `hosted_url`, `expire_at`, `order_limit`, `default_gateway`, `status`, timestamps, and more. Two large caveats, which is why the plugin's `checkout_list` still uses `/v1/checkouts`:

- The endpoint appears NOWHERE in Spiffy's own published OpenAPI spec (only `/v1/checkouts` and `/v1/checkouts/describe` are documented). Contract is unverified.

- The counts do not reconcile: `/v2/checkouts` reported `total_count: 33` while `/v1/checkouts` reported `count: 103` (6 active, 21 expired, 23 deleted on page 1) on the same account at the same moment. The v2 subset semantics are unknown (possibly excludes deleted, possibly product-system-era only). Do NOT treat `/v2/checkouts` as the full checkout inventory until Spiffy documents it.

The smoke script's gotcha 1.2 check now reports INFO instead of PASS; that is expected and is the signal that produced this entry.

### 9.3 Analytics endpoints verified live (r85)

- Both `/v2/analytics/capabilities` and `/v2/analytics/query` work with the ordinary bare `sk_` Bearer key. No OAuth.

- Both wrap their payload in the standard v2 `{data: {...}}` envelope. Capabilities returns `objects`, `metrics` (13, each with key, label, format, family, kind, description, and its compatible `group_by` list), `dimensions` (7), `intervals`, `compare`.

- Query results return currency metrics in CENTS, e.g. `totals: {revenue: {value: 2819669}}` is $28,196.69. Same cents convention as everywhere else in the API (gotcha 1.9).

- Dates must be UTC ISO 8601. Reports, by contrast, bucket dates in the report's own `timezone` field (legacy semantics). The two engines can disagree at day boundaries.

### 9.4 Quota-cost wording that is actually verifiable

Per standing feedback, tool descriptions only carry cost claims the upstream spec itself states: report-run POLLS count against the monthly API quota (spec says poll no faster than ~30 seconds, matching the worker pickup cadence); export-URL creation is one quota call; the signed CSV URL requires no authentication, so the download itself consumes none. The spec does NOT annotate a per-call cost on `/v2/analytics/query` or on results-page fetches; the plugin does not claim one beyond the generic "metered API call" caution in the skill.

### 9.5 Magic-link endpoints (in the spec since before r85, wrapped in v0.3.0)

`POST /v1/customers/{id}/login`, `POST /v1/customers/login` (by email, required field `email`), and `POST /v1/affiliates/{id}/login`. All return a flat `{magic_link_token}` (v1-style, no data wrapper). Spiffy does NOT email anyone; the caller is responsible for delivery. The customer variants accept an optional `url` for the post-login destination; the affiliate variant takes no body. The plugin gates all three behind confirmed_by_user plus the audit log because a token is a live login credential, and the downstream Academy auto-login portal must generate tokens server-side only (never expose the API key in a browser).

### 9.6 Dry-run and the postRead exemption

`SPIFFY_DRY_RUN=1` blocks every POST/PUT/PATCH/DELETE in `SpiffyClient`. That is correct for report runs (they consume quota and create run records) and magic links (credentials), but would have silently disabled `analytics_query`, which is a pure read that happens to travel as a POST. `SpiffyClient.postRead` exists solely for that endpoint and ignores dry-run; anything mutating must keep using `client.post`. The smoke script exercises the exemption live (one quota call per smoke run).

## Part 10 - Promotions after Spiffy r87 (2026-11-19)

Spiffy release r87 (17 November 2026) shipped the Promotions changes in API changelog Rev 10.26 (sections 2, 3 and 5) and Rev 11.26 (section 7). Verified against the live API on account 1008: a test session ran three throwaway $1 promos on 2026-11-18, and the v0.4.0 session made read calls and `/v2/promos/check` calls only.

### 10.1 A promo has a mode and an application

- `mode` is `shared` (default, one code everyone types) or `unique` (no code of its own, `promo.code` is `null`, one code issued per customer). It cannot be changed after creation (`PROMO_MODE_IMMUTABLE`).

- `application` is `checkouts` (default, the old behaviour: discounts only the checkout items it is attached to in the dashboard) or `products` (discounts any checkout line whose product, option or price is in `scope_targets`, on every checkout, with no attach and no re-publish).

- A `products` promo cannot auto-apply on a checkout. The buyer needs the `?c=CODE` link or must type the code.

- `scope_targets` is `[{type: product | product_option | product_option_price, id}]`. `[]` means every product.

- A `POST /v2/promos` that sends only a `code` still works and creates a shared checkouts promo whose `name` is the code.

### 10.2 Product scope needs a product behind the paid line

The changelog says `PROMO_FOREIGN_TARGET` means "a scope_targets entry belongs to another account". In practice Spiffy also refused it when the 2026-11-18 test scoped a promo to the paid line of checkout 21860, whose line has a price but no product behind it. On account 1008, 10 of 34 active checkouts were like this on 2026-11-18 (old v1-style checkout items, block-priced checkouts, and subscription lines with no product).

`GET /v2/checkouts/{id}?include=items` shows it directly. Each item carries `source`, `amount` (cents), `product_id`, `product_option_id` and `product_option_price_id`. A paid line (`amount > 0`) with `product_id: null` cannot be reached by a products promo. `/spiffy-promo` reads this through `checkout_get` to choose its path.

### 10.3 PUT /v2/promos/{id} is a partial update

Before Rev 10.26 an omitted field was written back as empty, so a request with only a new code wiped the discount, the limits and the expiry and still answered 200. Now an omitted field keeps its value. `null` clears `expire_at` and the discount types; on the numeric fields `null` means 0 (unlimited or forever). The code cannot be cleared. Proven live: an update sending only `expire_at` kept the discount and both limits.

Switching an attached promo to `application: products` answers 409 `PROMO_HAS_ATTACHMENTS` with the checkouts in `details.attachments`. Resend with `detach: true` to remove every attachment.

### 10.4 Codes are letters and digits only, amounts are cents

Since Rev 10.26 the server refuses a code with spaces or punctuation (400), percent above 100, and negative amounts or limits. The old `/spiffy-promo` code format `JANE-MAY26-A7KQ` now fails; the command generates `JANENOV26A7KQ`. Issued unique codes do contain a hyphen (`IDDTEST-VD6QUU`), because Spiffy builds them from `code_prefix`.

Amount offsets are in the smallest currency unit: the live $1 test promo stores `onetime_discount_offset: 100`. Before v0.4.0 `/spiffy-promo --amount 50` passed 50 straight through, which is 50 cents. The command now multiplies by 100.

### 10.5 Issued codes

`POST /v2/promos/{id}/codes` takes exactly one of `customer_id` or `email` (an unknown email creates a minimal customer). It is idempotent: an existing active code comes back with `created: false` and status 200. Refused for shared, inactive, ended or not-yet-started promos. Revoke and reissue answer 409 `PROMO_CODE_NOT_ACTIVE` for a redeemed code. Spiffy never emails a code; it fires the `promo:code_issued` webhook. A unique code with `is_locked_to_recipient` (default true) only passes the check for the email it was issued to.

### 10.6 POST /v2/promos/check is a read, and answers flat

It runs every check (`promotion_found`, `promotion_active`, `started`, `not_ended`, `plan_tier`, `code_status`, `recipient_match`, `applies_here`, `order_limit`, `per_customer_limit`, `discount_applicability`) and reports each one, never stopping at the first failure. The response is flat, `{promo, promo_code, checks}`, with no `data` wrapper, unlike the other v2 single-resource reads (Part 7.2). Pass at most one `context` (`checkout_id`, or one of the product grains). `applies_here` reads "1 of 1 lines: <product>" when the code reaches the checkout and "none of the N lines is in scope" when it does not. An unknown code returns 200 with every check failed.

It changes nothing, so the plugin sends it through `client.postRead` and it runs under `SPIFFY_DRY_RUN` (Part 9.6). Since Rev 11.26 `promotion_active` fails for an ended or not-yet-started promo too, not only a deleted one.

### 10.7 Gotcha 9.2 is resolved

`/v2/checkouts` and `/v2/checkouts/{id}` are now in Spiffy's published spec. The list returns active checkouts by default, which explains the 33 versus 103 count in 9.2: `/v1/checkouts` also lists expired and deleted ones. Its `search` covers `internal_name` and `offer_name`, not `url_slug`, so `checkout_list` (v1) stays the way to find a checkout by slug. Gotchas 1.2 and 1.4 are obsolete for detail reads.

### 10.8 Error details reach the caller

Spiffy puts the machine-readable reason in `details.reason` and field problems in `details.fields[]`. Only the error message survives the MCP tool boundary, so since v0.4.0 `parseErrorResponse` appends the details JSON to the message.

### 10.9 GET /v2/promos sends everything and is slow

Checked live on 2027-01-01 on an account with 281 promos. The endpoint ignores `search` and `per_page`, sends every promo (320 KB) and takes 15 to 30 seconds. The published spec says that it lists active promos, but it also sends expired ones (198 of the 281) and scheduled ones. `promo_list` does the search and the paging itself. To see whether one exact code exists, use `promo_check` with only the code. It takes 2 to 3 seconds, finds expired promos, and answers `promotion_found: false` with `promo: null` for a free code.

### 10.10 A date with no time is midnight UTC at the start of that day

Checked live on 2027-01-01. `expire_at: "2027-01-02"` came back as `2027-01-02T00:00:00.000Z`, which is 10 am in Brisbane on January 2 and 7 pm in New York on January 1.

### 10.11 A code with one use shows "Only 1 left" on the checkout

Seen on 2027-01-01 with `order_limit: 1` and the `?c=CODE` link. The customer sees the badge on the product.
