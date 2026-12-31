# Developer handover: RAM Mount Builder

For the developer who sets up and runs the app. Work through the steps **in
order**: each one has a "Done when" line, so you can tell it worked before you
move on. Everything is tried on the **development store** first. Never use GPS
City's live store for testing.

Shopify Admin API version: **2026-10**. App Home (admin screens): web components
**v2.0**. Branch: `claude/nice-johnson-75o1lz`. Nothing goes to `main` (which
deploys **production**) without Uncap's sign-off.

What exists today: the admin screens, the back end, and the storefront screens as
a theme app extension (`extensions/ram-builder`), tried only on the development
store in an unpublished theme. Notes for staff, with what is still to do before
launch: [`storefront-builder-staff.md`](storefront-builder-staff.md).

---

## Part 1: development (dev store)

### 0. Make the GitHub repository private

The repository holds the code only, but older commits contain a few numbers
taken from client data. GitHub → the repository → **Settings → General →
Danger Zone → Change repository visibility → Make private**. It has no forks.
(This can't be done from an automated session.)

**Done when:** GitHub shows the repository as **Private**.

### 1. A separate development app in Shopify (open security item M1)

`shopify.app.development.toml` has the placeholder
`client_id = "REPLACE_WITH_DEV_APP_CLIENT_ID"`. It used to carry the live app's
ID, so releasing the dev settings would have moved the **live** app's address and
webhooks to the development Preview.

- Dev Dashboard → create a new app, e.g. "GPSCity (Dev)".
- Put its Client ID in `shopify.app.development.toml` (`client_id`, public, not
  a secret) and the dev store's address in `dev_store_url`.
- Its client secret goes in step 3 (Preview secret), never in a file.

Every deploy command now runs `scripts/check-deploy-config.mjs` first. It stops,
changing nothing, while the dev app ID is a placeholder or equals the live
app's, or while a database ID is a placeholder.
Run it yourself to see what's left:

```bash
node scripts/check-deploy-config.mjs shopify-dev
node scripts/check-deploy-config.mjs worker-dev
```

**Done when:** `node scripts/check-deploy-config.mjs shopify-dev` says "look right".

### 2. Cloudflare storage

With Uncap's Cloudflare login. R2 may need switching on once in the dashboard.

```bash
npx wrangler d1 create gpscity-db        # production database
npx wrangler d1 create gpscity-dev-db    # development database
npx wrangler r2 bucket create gpscity-ram-feeds       # production RAM files
npx wrangler r2 bucket create gpscity-ram-feeds-dev   # development RAM files
```

Put each database's id in `wrangler.toml`: `gpscity-db` under `[[d1_databases]]`,
`gpscity-dev-db` under `[[previews.d1_databases]]` (the placeholders are
`00000000-…` and `11111111-…`). Database ids are not secrets.

**Done when:** no placeholder id is left in `wrangler.toml`, and (after step 4)
`node scripts/check-deploy-config.mjs worker-dev` says "look right".

### 3. Secrets (Preview)

Values go in the password manager and Cloudflare only: never in a file, a
commit, a ticket or a chat.

| Secret | What it is |
|---|---|
| `SHOPIFY_API_KEY` | The dev app's Client ID |
| `SHOPIFY_API_SECRET` | The dev app's client secret |
| `TOKEN_ENC_KEY` | Encrypts Shopify tokens in the database. Make one per environment: `openssl rand -base64 32` |
| `RAM_API_KEY` | RAM's API key, **when GPS City shares it**. Until then the nightly RAM update is skipped and says so; files can be uploaded by hand (step 8) |

```bash
npx wrangler preview secret put SHOPIFY_API_KEY --name development
npx wrangler preview secret put SHOPIFY_API_SECRET --name development
npx wrangler preview secret put TOKEN_ENC_KEY --name development
npx wrangler preview secret put RAM_API_KEY --name development   # when available
```

A lost `TOKEN_ENC_KEY` is not a disaster: staff open the app again and it gets
a new Shopify token.

### 4. Which stores can use the app

There is no setting for this in the code. A store that installs the app gets in
and sees only its own data; any other store is refused. **Shopify decides who can
install it**, so check this in the Dev Dashboard before the live app is installed
anywhere: open the live app → **Distribution** card → **Custom distribution**,
never Public (the choice can't be changed later). For several stores, keep "Allow
multi-store installs for one Plus organization" ticked; the stores must belong to
the same **Plus** organization
([distribution method](https://shopify.dev/docs/apps/launch/distribution/select-distribution-method)).
An app created in the store's own organization has no Distribution card; it is
installed from its Installs card.

### 5. Database changes, then the code

The database changes (migrations `0001`–`0012` in `migrations/`) must be applied
**before** the new code is deployed: migration `0004` moves product rows into
new tables that the code expects; `0005` adds the question flow tables (empty);
`0006` adds the saved dead-end check and a "restored from" column on the draft;
`0007` adds the shared count of calls to RAM (RAM allows 10 a minute; the
nightly import and Settings → Test key share it); `0008` and `0009` add the product and variant picture
link columns (without them, reading products from Shopify fails); `0010` adds RAM's
own picture link to each product of a RAM update (without it the Products list,
product pages and the RAM update fail); `0011` and `0012` mark every row with its
store. **On an app that is already running, follow README → "Deploy order" for
`0011` and `0012`** (back up, deploy straight after, run part of `0012` again).
After deploying, press **Read products from
Shopify** once so saved products get their images, and **Run RAM update** once so
RAM products get RAM's pictures.
Migrations already applied are skipped, so running the command again is safe.

```bash
npm run db:migrate:development:remote
npm run deploy:development
```

**Done when:** https://development-gpscity.uncap.workers.dev/api/health answers.

### 6. Release the Shopify settings, approve the access

```bash
npm run deploy:shopify:dev
```

This is `shopify app deploy`, which releases `shopify.app.development.toml`
(address, access scopes, webhooks, the app proxy) as a new app version. Shopify no longer
supports `shopify app config push`, so the old `config:push:*` scripts were removed
([App configuration](https://shopify.dev/docs/apps/build/cli-for-apps/app-configuration),
[Deploy app versions](https://shopify.dev/docs/apps/launch/deployment/deploy-app-versions)).

Then install or open the app on the dev store and approve the two accesses it
asks for: `read_products` ("View products") and `write_app_proxy` (lets the app
set up its storefront door; no store data)
([access scopes](https://shopify.dev/docs/api/usage/access-scopes)). Until the
store approves a newly added access, every admin request fetches a new Shopify
token: it still works, only more slowly, so approve it straight after releasing.

The release also sets up the **app proxy** (the storefront door, P7): shoppers
reach the app at `https://<store>/apps/ram-builder/…`, which Shopify signs and
forwards to the Worker's `/proxy/…`. Check it: open
`https://<dev store>/apps/ram-builder/v1/ping` in a browser. It should show
`{"ok":true,"loggedIn":false}` (and `true` when logged in as a test customer).
The same address on `development-gpscity.uncap.workers.dev/proxy/v1/ping`
directly must say "This request didn't come through the store." Staff
can rename the `/apps/ram-builder` part in Shopify (Settings → Apps → the app → App Proxy URL →
Customize URL); the app follows the new name.

**Done when:** the app opens in the dev store's admin and Overview says
"Connected to … Store access is working".

The `[auth] redirect_urls` entry is not used (the app signs in with token
exchange), but Shopify requires at least one, so it stays.

### 7. Shopify switches in the Dev Dashboard

- **Bulk operations** (Shopify's export for large product lists): the app →
  Settings → Access requests. Shopify switches this off again after **31 days**
  without use; the nightly product re-check keeps it in use
  ([bulk operations](https://shopify.dev/docs/apps/build/apis/graphql-admin/bulk-operations/queries)).
- **IP allowlist, test mode only**: Settings → IP allowlist → Manage. Cloudflare
  has no fixed outgoing addresses (except on Enterprise), so add Cloudflare's
  network **ASN 13335**, narrowed to **US** and **CA**, and press **Run test**
  (it checks the last 30 days of calls). **Don't turn on "Enforce"** until the
  test has been reviewed. Required for custom apps on stores outside your
  organization from 1 Jan 2027
  ([IP allowlist](https://shopify.dev/docs/apps/build/dev-dashboard/ip-allowlist)).

### 8. First data

- **RAM data:** with `RAM_API_KEY` set, RAM updates → **Run an import now**.
  Without it, upload a file to the development storage, then start the import in
  the app:

  ```bash
  npm run import:file -- /path/to/RAM-Shopify-Feed.json
  ```

  The RAM file is client data: keep it in Uncap-approved storage, **never** in
  the repository (it is public).
- **The store's products:** Products → **Read products from Shopify**.

Cloudflare Previews **don't run the nightly schedule**, so on the dev store both
are started by hand.

Where each part of a RAM product ends up in the database (which feed key goes to
which table and column, and which keys are not stored) is in
[`docs/ram-feed-to-database.md`](ram-feed-to-database.md).

### 9. The dev-store checklist

Work through [`docs/dev-store-checks.md`](dev-store-checks.md) and tick every
box. These are the things that could only be checked inside Shopify's admin.

### 10. Uninstall test

Uninstall the app from the dev store. **Done when:** the store is marked inactive
and its token revoked (this prints no token):

```bash
npm run db:console:development:remote -- "SELECT domain, is_active, access_token = 'REVOKED' AS revoked FROM shops"
```

Expect `is_active` 0 and `revoked` 1. Check within 48 hours: after that, "erase my
data" removes the store's row. 48 hours later Shopify sends "erase my data"
(`shop/redact`); what it removes and keeps is in the README ("Shop data, tokens
and webhooks").

---

## Part 2: going live (GPS City's store)

### 11. Production, only with Uncap's OK

1. Production secrets: the same four as step 3, with the **production** app's
   values and a **new** `TOKEN_ENC_KEY`:

   ```bash
   npx wrangler secret put SHOPIFY_API_KEY
   npx wrangler secret put SHOPIFY_API_SECRET
   npx wrangler secret put TOKEN_ENC_KEY
   npx wrangler secret put RAM_API_KEY
   ```

2. The live app uses custom distribution (step 4).
3. Database changes first, then the code, then Shopify's settings:

   ```bash
   npm run db:migrate:remote
   npm run deploy
   npm run deploy:shopify:prod
   ```

4. GPS City's staff open the app and approve its two accesses ("View
   products", and the app proxy permission). Then switch on
   bulk operations and set up the IP allowlist test (step 7) for the production
   app.
5. First data as in step 8. Upload a file to production storage only with
   Uncap's OK (`npm run import:file -- <file> --production`).

### 12. The first night

The nightly job runs at **2:30 AM Los Angeles time** (two UTC schedules in
`wrangler.toml`, and the code checks the local hour, so summer time is handled).
It updates RAM's data once (if RAM's file changed), then re-reads the products of
each store the app serves, one store after the other. A store that fails doesn't
stop the next one, and each store sees its own result on its Overview.

**Done when:** next morning, Overview shows last night's result and no red
"Needs attention" item.

---

## Part 3: running it day to day

### Where to look

- **Overview → Needs attention:** what staff see. Messages are plain; the
  technical detail is in the server log.
- **Server log:** Cloudflare dashboard → Workers → `gpscity` → Logs. Each request
  line has the method, path, result and time only: never the part after "?",
  never tokens or customer data.

### What the log lines mean

| Log line starts with | What happened | What to do |
|---|---|---|
| `[nightly import]` | The nightly RAM update stopped unexpectedly. Yesterday's data stays live | Read the detail; it tries again the next night. If it repeats, run the import by hand and watch the log |
| `[import]` | An import broke part-way (detail and import id). Nothing was changed | Same as above. A database error here may need Cloudflare's status page |
| `[feed file]` | RAM's file was cut off or damaged | Usually a bad download; the next night's file normally fixes it. If it repeats, check with RAM |
| `[nightly products]` | The nightly re-read of one store's products didn't start (the line names the store's ID) | Check that store's Shopify access (its Settings) and that bulk operations are still switched on (step 7) |
| `[nightly store]` | One store's night couldn't be read or saved (the line names the store's ID). The other stores got their turn | Read the detail; it is tried again the next night |
| `[product export]` | Shopify's export ended without finishing, or its result couldn't be downloaded | Staff can press "Read products from Shopify" again. If it repeats, check bulk operations and Shopify's status page |
| `[matching] relink failed` | Product links couldn't be recalculated; the old links stay in use | Read the detail; the next import or product read tries again |
| `[auth] install failed` | A sign-in couldn't get a Shopify token | Check `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET` and `TOKEN_ENC_KEY` |
| `[webhooks] ignored` | A Shopify notification from a store without the app, or over 1 MB, was acknowledged and ignored | Nothing, unless that store should have the app (then a staff member opens the app there once) |
| `[webhooks] handler failed` | A Shopify notification couldn't be processed | Read the detail; the nightly re-check catches product changes anyway |
| `[error]` | Anything else unexpected; staff saw "Something went wrong." | Read the detail and fix the cause |

### Common jobs

- **A bad RAM update went live:** RAM updates → open an earlier import → **Roll
  back to this import**. Staff corrections are kept.
- **"Shopify access has expired":** a staff member opens the app in Shopify's
  admin; it renews by itself.
- **"This app isn't installed on this store."** (shoppers' requests): a staff
  member opens the app in that store's Shopify admin once.
- **A deploy fails with a database error:** the database changes weren't applied
  first (step 5 / step 11).
- **Before going back to a version of the app from before answer pictures** (Question flow →
  Choose picture): publish a question list without pictures first. The older app doesn't know
  the "pictures" setting, so it would refuse the list and give shoppers the default questions.
- **Shoppers see the wrong questions after a publish:** Question flow → History
  → **Restore as draft** on the last good version, check it, then **Publish**.
  Every version is kept. The Builder uses a published list within 30 seconds.
- **Publish shows "Someone else made a change":** another staff member saved
  or published first. Reload the page and look again before publishing.

---

### Adding another store

1. Check the store may install the app (step 4: custom distribution, same Plus
   organization) and send its owner the install link from the Dev Dashboard.
2. A staff member of that store opens the app once: that creates the store's record.
   RAM's data is already there; nothing is copied from another store.
3. Staff follow "Set up this store" on Overview (`docs/storefront-builder-staff.md` →
   "A new store: first set-up"). If they do nothing, the nightly job reads the
   products that night.

No code, setting or database change is needed. The app proxy address and webhooks
come with the app's configuration. Shoppers in the US and Canada are supported;
other countries need development.

## Part 4: tests

```bash
npm test             # all automated tests (made-up data)
npm run typecheck
npm run build
```

Tests that use the real RAM and GPS City files read them from paths on your own
computer (never the repository) and are skipped without them:

```bash
RAM_FEED_FILE=/path/to/RAM-Shopify-Feed.json \
GPS_PRODUCTS_FILE=/path/to/GPS-City-products.csv \
REAL_EXPECTED_FILE=/path/to/real-expected.json npm test
```

**The private answers file (`REAL_EXPECTED_FILE`).** The repository is public,
so the real-data tests don't hold their expected answers (counts, real part
numbers, device names, the Builder's acceptance answers A–E). They read them
from a private JSON file kept next to the real files. Its sections: `feed` (RAM
file totals), `catalog`, `matching`, `products`, `examples`, `acceptance` and
`search`; the example file shows every key with made-up values.

1. Copy `docs/real-expected.example.json` to a folder **outside** the
   repository (e.g. next to the RAM feed) and name it `real-expected.json`.
   `.gitignore` refuses `real-expected*.json` as a second guard.
2. Replace its made-up values with the real answers for the RAM file you test
   with (for the 28 Oct 2026 file, Uncap has them). Delete the `_about` line.
3. Point `REAL_EXPECTED_FILE` at it, as above.

Without the real files, those tests show as **skipped**. With the real files
but a missing answer, a test **fails** and names the missing key, so nothing
passes unchecked. Never paste the real answers into a test, a ticket or a chat.

Rules: if a test fails, report the failure; never change a test's expected
answer to make it pass without Uncap's OK.

---

## Part 5: open items and boundaries

**Person-only list (Jaydeep, before the dev-store checks)**
1. Make the GitHub repository private (step 0).
2. A separate development app; its Client ID in `shopify.app.development.toml`
   (step 1). The deploy commands refuse to run while it is a placeholder.
3. Real D1 database IDs in `wrangler.toml` (step 2); custom distribution for the
   live app (step 4); secrets in the Preview settings (step 3).
4. Migrations 0001–0012 on the database **before** the code (step 5).
5. Release the Shopify settings and approve `write_app_proxy` on the store
   (step 6).
6. IP allowlist **test** with Cloudflare's network before **1 Jan 2027** (step
   7). *Needs checking:* the ASN 13335 is Cloudflare's widely published
   number, but it wasn't confirmed from Cloudflare's own docs in this session.
7. Then work through `docs/dev-store-checks.md`, sections 1–13.

**Waiting on others**
- M1: the separate development app (step 1).
- RAM's API key (GPS City to share it).
- **Uncap's decisions:** P2 "sold in a market" (US / Canada; recommended:
  Shopify's `publishedInContext`, so Canada follows GPS City's own Markets
  set-up), P5 staff names in the history (recommended: skip), P6 RAM's
  sellable / discontinued files (waiting for a sample from RAM).
- GPS City's sign-off on the import limits and the ranking order, and on
  **decision 11** (is a product sold in Canada?). Until then the Builder doesn't
  check the market, and Overview says so.

**Security review (P14)**
Fixed, with tests (Uncap's OK):
1. Storefront speed limits: the shopper's address is the last entry Shopify
   wrote in `X-Forwarded-For` (not the first, which a shopper can fake); one
   signed request address is capped too; the check before add to cart has its
   own limit (`PROXY_CART_LIMIT`, 20 a minute per shopper, `wrangler.toml`).
   Confirmed on the dev store (23 Dec 2026): a made-up address doesn't give a
   fresh limit (A.11), and two different shoppers get separate limits (a
   phone on mobile data still worked while a laptop was refused).
2. The deploy check now runs whatever the project folder is called.
3. `/v1/cart/check` answers odd `kind` values with the plain 400.

Left as it is (Uncap's choice): staff hides reach the Builder, search and the
cart check within a minute, not at once (each Worker copy keeps data for 60
seconds).

**Not built (OUT OF SCOPE, each needs Uncap's approval first)**
- On the storefront: Add-ons, "See other options", "Included" hardware, quantities
  other than 1, saving a kit.
- **Saved kits (P12, skipped by Uncap's decision).** The app stores no
  customer data, so the privacy webhooks only record the request, and no
  `read_customers` access is asked for. If saved kits are wanted later, they
  need: customer data deletion and data requests handled, `read_customers` (or
  a test proving Shopify sends `customers/redact` without it), and Shopify's
  protected customer data request in the Dev Dashboard.
- **Alert emails (dropped for now, Uncap's decision).** Nothing is emailed, and
  Settings no longer has an alert address. Nightly problems show on Overview →
  Needs attention. If wanted later, Cloudflare Email Sending to one verified
  address is free (it was in public beta in Dec 2026).
- GPS City's product price on the product page.
- A one-time download link, if Shopify's admin blocks the CSV Export.
- Clearing old RAM files from R2 storage. Old imports are tidied from the
  database (14 kept by default), but their files stay in R2.
- Staff names in the history (it shows Shopify staff ids today).
- Question flow wording in other languages (English only today).
- Product images.

**The storefront screens (`extensions/ram-builder`)**
Two app blocks: `blocks/mount-builder.liquid` and `blocks/builder-shortcuts.liquid`.
Plain JavaScript, no build step, no outside files. `ram-builder.js` draws the start
screen and loads the other files only when they are needed. Every class starts with
`gcrb`, so our styles and the theme's stay apart. All fixed words are in
`locales/en.default.json`.
- **Publishing:** `shopify app dev` puts changes on the dev store; `shopify app deploy`
  releases them, together with the app's settings. Deploy the Worker first: the
  screens use what it answers.
- **Addresses:** the answers are in the page address (`?path=…&device=…`), so refresh,
  Back and shared links work. Every change of the address goes through `write()` in
  `ram-builder-steps.js`; a direct `history.pushState` would make a `#` link
  redraw the screen.
- **Limits:** Shopify allows 10,000 bytes (compressed) of JavaScript and six headers
  or paragraphs in a block's settings before it complains. `scripts/storefront-extension.test.ts`
  checks this, the words, the class names and the files. `shopify theme check` reports
  `ram-builder.js` as too large because it counts the uncompressed size.
- **No automatic tests in a browser:** clicks, focus and Back are checked by hand
  (`docs/dev-store-checks.md`, A.8d–A.8s).
- **Known:** two tests in `scripts/import-file.test.ts` fail on Windows only; they
  have nothing to do with the storefront.

The screens get everything through `/apps/ram-builder/v1/…` (see the README,
"Storefront door"). How they add to the cart, and what anything else that adds must do:
1. Just before adding, call `POST /v1/cart/check` with the kit (or swap, or
   part). Add **only** the `lines` it returns, and only when `"ok": true`.
   Otherwise show its `message` (it names each problem; nothing is added).
   With `"retry": true`, Shopify couldn't be asked: offer "Try again".
2. Add all lines in **one** `/cart/add.js` request (`items: [{ id, quantity,
   properties }]`), as Shopify's Cart API describes
   (https://shopify.dev/docs/api/ajax/reference/cart). Shopify's docs say that
   when stock runs short it adds **only what's available** and answers 422; on
   a 422, read the cart and look for that kit's lines (same `_kit_id` value). If
   some are there, never leave them silently: remove them, or ask the shopper.
   A single line has no `_kit_id`: compare that variant's quantity before and
   after instead, and never match on a missing id. Then show the message. Our
   own block does this for kits, always one at a time, and asks the shopper
   (`extensions/ram-builder/assets/ram-builder-cart.js`).
3. The `_kit` property (which kit) and `_kit_id` (new for every kit added, only
   when it has several lines) are "private": hidden at checkout, shown on the order in
   the Shopify admin. The theme's own cart page must hide properties starting
   with "_" (Shopify's docs: "you must modify the theme's codebase").
4. Prices always come from Shopify on the storefront; the app never sends one.

**Never**
- Commit RAM's feed, GPS City's product files or anything made from them. The
  repository is public; `.gitignore` refuses these files, and
  `scripts/gitignore.test.ts` checks it.
- Test on GPS City's live store.
- Put a secret in a file, a log, a ticket or a chat.
