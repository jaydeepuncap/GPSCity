# GPSCity

Shopify embedded app running on Cloudflare Workers. Project skeleton only —
structure mirrors Uncap Garage (React admin front end + Cloudflare Worker backend).

## Stack

| Layer          | Tech                          |
| -------------- | ----------------------------- |
| Edge runtime   | Cloudflare Workers + Hono     |
| Embedded admin | Vite + React                  |
| Tooling        | Wrangler 4 (Cloudflare CLI)   |

Versions match Uncap Garage except Wrangler 4 (Garage: 3) and React Router 7
(Garage: React Router DOM 6), upgraded to clear known security advisories.
Note: in Wrangler 4, `wrangler kv` / `wrangler r2` commands act on local data
by default — add `--remote` to act on Cloudflare.

Shopify API version: `2026-10` (latest stable; see
https://shopify.dev/docs/api/usage/versioning).

## Layout

```
worker/   Cloudflare Worker (Hono) — backend / API
app/      Embedded admin front end (React)
```

## Branches and Cloudflare

There is **one** Cloudflare Worker, `gpscity`. Development does not get its own
Worker; it runs as a Cloudflare **Preview** of the same Worker
([Previews docs](https://developers.cloudflare.com/workers/previews/), open beta).
Preview settings live under `[previews.vars]` in `wrangler.toml`.

| Branch        | Command                      | Goes to                                           |
| ------------- | ---------------------------- | ------------------------------------------------- |
| `development` | `npm run deploy:development` | Preview: https://development-gpscity.uncap.workers.dev |
| `main`        | `npm run deploy`             | **Production**: https://gpscity.uncap.workers.dev |

> ⚠️ `npm run deploy` always publishes to **production** (same Worker).
> From the `development` branch, use `npm run deploy:development`.

## First-time setup

```bash
# Use the Node version in .nvmrc
nvm use

# Install dependencies
npm install

# Local settings: copy the template and fill in values locally
cp .env.example .dev.vars

# Run front end + Worker locally
npm run dev
```

## Shopify app config

Custom app (single client store, not the App Store). Two Shopify CLI config files:

| File                           | Shopify app     | App URL                                        |
| ------------------------------ | --------------- | ---------------------------------------------- |
| `shopify.app.development.toml` | GPSCity (Dev)   | https://development-gpscity.uncap.workers.dev  |
| `shopify.app.toml`             | GPSCity         | https://gpscity.uncap.workers.dev              |

Before first use, fill in each file's `client_id` (public, not a secret) and the
dev file's `dev_store_url`. Access scopes are empty and there are no webhook
subscriptions yet — each is added with the feature that needs it.

```bash
npm run shopify:dev          # run against the dev store (development config)
npm run config:push:dev      # push development config to Shopify
npm run config:push:prod     # push production config to Shopify
```

## Secrets

Never commit secrets. Locally they live in `.dev.vars` (git-ignored).
In Cloudflare they are set per target:

```bash
# Production
wrangler secret put SHOPIFY_API_KEY
wrangler secret put SHOPIFY_API_SECRET

# Development Preview
wrangler preview secret put SHOPIFY_API_KEY --name development
wrangler preview secret put SHOPIFY_API_SECRET --name development
```
