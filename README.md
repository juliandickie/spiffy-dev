# Spiffy Claude Code Plugin

Talk to the [Spiffy](https://spiffy.co) platform from Claude Code. Look up customers, generate reports, add notes, and create one-off promo codes, all in natural language.

## What it does

- **Customer lookup**. "look up jane@example.com" returns her orders, subscriptions, payments, and notes.
- **Analytics**. Dashboard-accurate revenue, orders, AOV, LTV, conversion rate, MRR, churn, and refund numbers via the server-side analytics engine, with time series, period comparisons, and UTM/channel attribution breakdowns.
- **Server-side reports**. Create, run, and export the six Spiffy report types (product sales, affiliate performance, attribution, checkout performance, payment plans, customer cohort LTV) with async runs and signed CSV downloads. `/spiffy-report` manages saved and scheduled reports with a confirmation gate.
- **Reports (client-side skills)**. MRR snapshots, affiliate performance, churn, top products, all with canonical markdown output; these now prefer the server-side engines and fall back to client-side computation.
- **Commerce diagnostics**. Active commerce surface enumeration (what are we currently selling), checkout health snapshot (any stale or `-em` style variants to clean up), and a recent-orders smoke test for use after disabling checkouts.
- **Activity log**. `events_list` reads the account audit trail (who changed what, automated billing actions, card updates).
- **Magic-link logins**. `/spiffy-login-link <customer>` generates a customer or affiliate login token with a confirmation gate (the token is a live credential; Spiffy does not email it).
- **Add notes**. `/spiffy-note <customer> "<text>"` with a confirmation gate.
- **Create one-off promo codes**. `/spiffy-promo <customer> --percent 20 --expires 7d --checkout-url URL` creates a code scoped to the product behind that checkout (no dashboard step), checks it with `promo_check`, and drafts a customer message with the `?c=CODE` link. Checkouts with no product behind the paid line fall back to a checkout-driven code plus dashboard attach steps.
- **Promotions (Spiffy r87)**. Partial promo updates (`promo_update`), unique per-customer codes (`promo_code_issue`, `promo_code_list`, `promo_code_get`, `promo_code_revoke`, `promo_code_reissue`, `customer_promo_codes`), and `promo_check`, which reports every reason a code does or does not work for a customer on a checkout.

## Requirements

- [Claude Code](https://claude.com/claude-code) installed and working
- Node.js ≥ 18
- A Spiffy API key (get one from Settings → API in your Spiffy dashboard)
- *(Optional)* 1Password CLI (`op`) if you want to store the key there instead of in an env file

## Install

The plugin is distributed via a Claude Code [plugin marketplace](https://code.claude.com/docs/en/plugin-marketplaces) hosted in this repo. Inside Claude Code:

1. **Add the marketplace** (one-time):

   ```
   /plugin marketplace add juliandickie/spiffy-plugin
   ```

2. **Install the plugin:**

   ```
   /plugin install spiffy@idd-plugins
   ```

That's it. The MCP server ships as a self-contained pre-built bundle (`plugin/mcp/dist/index.js`), so no `npm install` step is needed on the user side. Restart Claude Code to pick up the new MCP server.

To get updates, run `/plugin marketplace update idd-plugins` and then `/plugin install spiffy@idd-plugins` again.

> **Local development install:** if you've cloned the repo and want Claude Code to load it from your working tree, run `cd mcp && npm install && npm run build` once, then point Claude Code at `./plugin/` (the plugin source directory). See [Development](#development) below.

## Configure your API key

Choose one of three methods:

### Option A: environment variable (simplest)

```bash
export SPIFFY_API_KEY=your_64_char_hex_key
```

(Real Spiffy keys are bare 64-character hex strings; there is no `sk_live_` style prefix.)

Add it to your `~/.zshrc` or `~/.bashrc` to persist.

### Option B: 1Password reference (recommended for teams)

Store your key in 1Password, then set:

```bash
export SPIFFY_API_KEY=op://YourVault/Spiffy\ API/credential
```

Requires the [1Password CLI](https://developer.1password.com/docs/cli/) installed and signed in (`op signin`).

### Option C: config.toml fallback

Create `~/.config/spiffy-plugin/config.toml`:

```toml
api_key = "your_64_char_hex_key"
```

This is read if `SPIFFY_API_KEY` is not set.

## Verify it works

Launch Claude Code and ask:

> "Use the Spiffy plugin to look up my account."

Claude should call the `account_get` tool and return your account details (account_id, account_name, user_id, user_email, user_name).

## Usage examples

**Customer inquiry:**
> "Find jane@example.com in Spiffy and show me her subscription status and recent payments."

**Add a note:**
> `/spiffy-note jane@example.com She called today about a refund, approved for $99.`

**Generate a promo:**
> `/spiffy-promo jane@example.com --percent 25 --expires 7d --checkout-url https://checkout.spiffy.co/advanced-endo`

**Run a report:**
> "Run the MRR snapshot for this month."
> "Show me the top 5 courses by revenue in Q1 2026."

**Analytics:**
> "Revenue last month vs the month before."
> "Where did June orders come from, broken down by utm_source?"
> `/spiffy-report run 31` (trigger a saved report, poll it, and read the stats)

**Commerce diagnostics:**
> "What are we currently selling on Spiffy?"
> "Run a checkout snapshot and flag any stale `-em` variants."
> "Check recent orders to confirm the funnel is healthy after I disabled those checkouts."

## Configuration reference

| Env var | Default | Purpose |
|---|---|---|
| `SPIFFY_API_KEY` | (none) | **Required, unless the key is in `config.toml`.** Your Spiffy API key (literal or `op://` reference). |
| `SPIFFY_BASE_URL` | `https://api.spiffy.co` | Override for testing. It must start with `https://`, or be on `localhost`. |
| `SPIFFY_DRY_RUN` | unset | Set to `1` to block all writes and return synthetic responses (for testing). Any value except `0`, `false`, `no` or `off` turns it on. |

## Troubleshooting

**"SPIFFY_API_KEY is not set"**. See Configure section. Check that the env var is visible to Claude Code (re-launch it after setting).

**"API key invalid (401 Unauthorized)"**. Regenerate your key in the Spiffy dashboard at Settings → API, then update your env var or 1Password entry.

**"Failed to resolve 1Password reference"**. Install `op` CLI and sign in with `op signin`. Verify the reference is valid: `op read "op://Vault/Item/field"`.

**Promo was created but doesn't apply at checkout**. Run `promo_check` with the code, the customer's email and the checkout id; it lists every failing check. A `products` promo needs the `?c=CODE` link or a typed code, because it cannot auto-apply. A `checkouts` promo (the default, and the fallback for checkouts whose paid line has no Spiffy product) still has to be attached to the checkout in the Spiffy dashboard; `/spiffy-promo` gives a direct link.

## Audit log

Every write that Spiffy confirmed (notes, promo creation and updates, issued-code issue, revoke and reissue, saved-report changes, magic-link token generation) is logged to:

```
~/.local/share/spiffy-plugin/audit.log
```

One line per operation: timestamp, operator, action, response ID, and the confirmation summary the user approved. A write that ended without a clear answer is not in the log, and its error says so. The log holds customer emails, so a new one is readable by you only. For a log from before this version, run `chmod 600 ~/.local/share/spiffy-plugin/audit.log`. Rotate or archive periodically.

## License

MIT (subject to IDD confirmation before open-sourcing).

## Development

```bash
cd mcp
npm install           # installs deps AND configures git hooks (once)
npm run test          # run unit tests (mock-driven)
npm run test:watch    # watch mode
npm run smoke         # live-API smoke test (read-only, requires SPIFFY_API_KEY)
npm run typecheck     # TypeScript check (src + tests + scripts)
npm run build         # compile to dist/
npm run dev           # run via tsx (no build needed)
```

### Live-API smoke

`npm run smoke` runs `mcp/scripts/smoke.ts` against your real Spiffy account. It is read-only (forces `SPIFFY_DRY_RUN=1`) and exits non-zero on any failure, so it is safe to wire into CI if you have a credential to stash there. It verifies the bug-fix regression guards and the documented gotcha behaviours.

The script loads `SPIFFY_API_KEY` from the repo-root `.env` automatically. If you do not have a `.env`, export the key in your shell first.

Why this exists. Mock-driven unit tests verify code against documentation; they cannot catch drift when documentation is wrong (which it has been multiple times for Spiffy). The live smoke is the only thing that catches structural drift early. See `docs/spiffy-api-gotchas-and-patterns.md` Part 7 for the story.

### Git hooks

This repo uses a lightweight `pre-push` hook at `.githooks/pre-push` that blocks accidental direct pushes to `main` (GitHub free-tier private repos don't get platform-side branch protection). The hook is activated automatically by `npm install` in `mcp/`. It sets `git config core.hooksPath .githooks` for your clone.

To push changes, always use a feature branch + PR:

```bash
git checkout -b feat/your-feature
git push -u origin feat/your-feature
gh pr create --base main
```

Emergency override (use sparingly): `git push --no-verify`.

## For plugin integrators

If you are extending this plugin or troubleshooting an integration, start with `docs/spiffy-api-gotchas-and-patterns.md`. It captures non-obvious behaviours of the Spiffy API discovered during real-world integration work. Highlights.

- `/v1/checkouts` lists every checkout (active, expired, deleted) with 4 fields; `/v2/checkouts` lists active ones only by default. `checkout_list` uses v1, and `checkout_get` reads `/v2/checkouts/{id}` for line items and the product behind each line.

- `status: "active"` on a checkout means "exists in admin", not "publicly purchasable". The plugin's tool descriptions and the active-commerce-surface skill both surface this distinction.

- `is_active: true` on a product is catalogue state, independent of whether any checkout is live. Legacy products often keep this flag true for grandfathered subscription delivery.

- Prices live nested at `options[].prices[].amount` and are in cents, not dollars. Only the detail endpoint (`product_get`) exposes them.

- Pagination shape differs between v1 (`{count, page, checkouts[]}`) and v2 (`{data, meta: {pagination: {...}}}`). Note pagination on v2 lives at `meta.pagination`, not top-level. The plugin passes both shapes through unchanged.

The full doc covers 12 gotchas plus reusable patterns. Reading it before extending the plugin will save you the same hours we spent.

## Contributing

Currently closed for external contributions while we validate internally at IDD. Once open-sourced, we'll accept issues and PRs via the GitHub repository.
