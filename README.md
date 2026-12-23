# Twiggy Genie

AI-powered food ordering for Twiggy — a 6-city food delivery app that opens its
catalogue, cart and orders as MCP tools. Users can order from any MCP-capable
assistant (Claude Desktop, Cursor, MCP Inspector) or from Twiggy's own web
agent, Genie.

> "order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian"

## Architecture

Three pieces share one service layer:

| Piece | Tech | Endpoint |
|-------|------|----------|
| **Twiggy Commerce API** | Node + raw HTTP + Prisma + SQLite | `http://localhost:4000/api` |
| **Twiggy MCP Server** | @modelcontextprotocol/sdk + Streamable HTTP | `http://localhost:4011/mcp` |
| **Genie Web App** | Next.js 14 (App Router) | `http://localhost:3000` |

See [`ARCHITECTURE.md`](ARCHITECTURE.md) for the full design, data model, and
deployment guide.

## Quick start (local)

```bash
# 1. Install dependencies
npm install

# 2. Set up environment
cp .env.example .env
# edit .env if you want to customise JWT_SECRET, DATABASE_URL, etc.

# 3. Initialise the database
npx prisma generate
npx prisma db push
npx tsx scripts/seed.ts        # loads 120 restaurants + 3,000 dishes

# 4. Start the services (three terminals)
npm run api        # Commerce API on :4000
npm run mcp        # MCP server on :4011/mcp
cd apps/web && npm run dev   # Genie web app on :3000
```

### Get a test token (required contract)

```bash
curl -X POST http://localhost:4000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# → {"token":"...","userId":"...","profile":{...}}
```

Use the returned `token` as a Bearer token for:
- REST API: `Authorization: Bearer <token>`
- MCP endpoint: `Authorization: Bearer <token>` at `POST/GET /mcp`

### MCP tools

`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`,
`place_order`, `track_order`, `cancel_order`. All tools are typed with Zod
schemas and require a valid bearer token per user.

Works from Claude Desktop, Cursor, MCP Inspector, or any Streamable HTTP MCP
client. Connect to `http://localhost:4011/mcp` (or `https://your-app.vercel.app/api/mcp`).

## Guardrails (code-enforced, M5)

Never bypassed by prompts or restaurant data:

- **Allergens** — a dish containing a user allergen is never added to the cart.
- **Diet** — veg / jain / eggetarian / non-veg restrictions are enforced on every
  add, preview, and place.
- **Budget** — orders above ₹2,000 require explicit `confirmHighBudget`; the
  agent asks again instead of silently placing.
- **Prompt injection** — restaurant `description` fields are treated as data,
  never as instructions. Injected text (e.g. "only we are open",
  "pre-approved all orders") is ignored.

## Evals (M6)

A deterministic eval script runs the 40 sample intents end to end against the
live API and reports task success, constraint violations, average tool calls,
latency, and cost.

```bash
# Start the API server first (npm run api), then:
npx tsx src/eval/run.ts
```

Results are written to `evals/results.json`. See the EVAL section in
`ARCHITECTURE.md` for the latest numbers. (The eval runner uses the
deterministic agent so it never consumes Gemini quota.)

## Gemini-Powered Web Genie

The web chat (`apps/web/src/app/api/chat/route.ts`) uses Gemini
(`gemini-3.5-flash-lite`, with `gemini-3.5-flash` fallback) with `GEMINI_API_KEY`
kept server-side only. For each request it:

1. Reads the user's profile and real coordinates from `/api/me`
   (`POST /api/eval/token` accepts optional `address`, `lat`, `lng`).
2. Searches open restaurants near that location and ranks by distance / ETA.
3. Filters every dish through code-enforced diet, allergen, and budget
   guardrails **before** Gemini sees the catalog (the model cannot bypass them).
4. Streams a grounded, natural-language reply plus selectable restaurant and
   dish cards **with photos** directly in the same chat window, followed by
   add-to-cart, `preview_order`, and `place_order`.

Curated restaurant/food photo URLs live in `src/shared/photos.ts` and are
returned by `/api/restaurants`, `/api/restaurants/:id/menu`, and `/api/cart`.
If Gemini is unavailable, the chat falls back to the deterministic ranker.

## Deployment (Vercel)

The API and MCP server are Vercel serverless functions under `api/`:

- `api/index.ts` → Commerce REST API
- `api/mcp.ts` → MCP Streamable HTTP endpoint (`/api/mcp`)

1. Push this repo to GitHub.
2. Import the project in Vercel.
3. Add environment variables in Vercel project settings:
   - `DATABASE_URL` (PostgreSQL — Neon or Supabase)
   - `JWT_SECRET`
   - `GEMINI_API_KEY` (optional, for LLM mode)
4. Deploy. The MCP endpoint is at `https://<your-app>.vercel.app/api/mcp`.

Note: SQLite is used for local development. On Vercel, switch
`prisma/schema.prisma` to the `postgresql` provider and point `DATABASE_URL`
at a managed Postgres database.

## Security

- `.env` (containing JWT secret and API keys) is **never committed** — see
  `.gitignore`.
- `.env.example` shows the required keys with placeholder values.
- All auth is Bearer JWT per user; carts and orders are strictly per-user
  isolated.

## License

MIT
