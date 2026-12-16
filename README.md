# GPSCity

Shopify embedded app running on Cloudflare Workers. Project skeleton only —
structure mirrors Uncap Garage (React admin front end + Cloudflare Worker backend).

## Stack

| Layer          | Tech                          |
| -------------- | ----------------------------- |
| Edge runtime   | Cloudflare Workers + Hono     |
| Embedded admin | Vite + React                  |
| Tooling        | Wrangler (Cloudflare CLI)     |

Shopify API version: `2026-10` (latest stable; see
https://shopify.dev/docs/api/usage/versioning).

## Layout

```
worker/   Cloudflare Worker (Hono) — backend / API
app/      Embedded admin front end (React)
```

## Branches

- `development` — day-to-day work; deploys to the `gpscity-dev` Worker.
- `main` — production; deploys to the `gpscity` Worker.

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

## Secrets

Never commit secrets. Locally they live in `.dev.vars` (git-ignored).
In Cloudflare they are set with `wrangler secret put <NAME>`.
