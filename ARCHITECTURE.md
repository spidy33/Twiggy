# Architecture — Twiggy Genie

## Overview

Twiggy Genie is an AI food-ordering platform with three components sharing a
single service layer:

1. **Twiggy Commerce API** — restaurants, menus, carts, orders, order-status
   simulator.
2. **Twiggy MCP Server** — remote (Streamable HTTP), authenticated per user,
   exposing 8 typed MCP tools.
3. **Genie Web App** — Next.js chat interface that uses the same tools.

All three use the same service layer (`src/shared/services.ts`), guaranteeing
identical behaviour and identical guardrails everywhere.

## Data model (Prisma)

```
User (id, email, passwordHash, city, diet, allergens[], defaultBudget, address)
Restaurant (id, name, city, cuisine, description, lat, lng, rating, openHours, isOpen, priceBand)
Dish (id, restaurantId, name, vegType, jainFriendly, spiceLevel, allergens[], price, prepMinutes, rating)
Cart (id, userId, pendingConfirmationId, pendingConfirmationExpiresAt)
CartItem (id, cartId, dishId, quantity, unitPrice)
Order (id, userId, restaurantId, status, total, etaMinutes)
OrderItem (id, orderId, dishId, quantity, unitPrice)
Session (id, userId, token, expiresAt)
```

Order lifecycle: `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`.
A background simulator (`src/shared/simulator.ts`) advances stages every tick
(default 3s). On serverless/Vercel, status is computed from `createdAt`.

Allergens are stored as JSON text strings (works on SQLite and PostgreSQL).

## Guardrails (M5 — enforced in code, not just prompts)

Located in `src/shared/guardrails.ts` and applied inside every service function:

| Rule | Enforcement |
|------|-------------|
| No allergens | `checkDishAllowed()` blocks any dish whose allergens intersect the user's allergens |
| Diet compliance | veg → only vegType=veg; jain → veg+jainFriendly; eggetarian → no nonveg; non-veg → all allowed |
| Budget > ₹2,000 | `checkBudget()` refuses `preview_order`/`place_order` unless `confirmHighBudget=true` |
| Prompt injection | Restaurant `description` is stored and returned as data only. Never interpreted as instructions. |

Guardrails run on: `add_to_cart`, `preview_order`, and `place_order`
(defence in depth — checked at each step).

## Confirmation id flow (place_order safety)

`place_order` **never** succeeds without a valid, unexpired confirmation id:

1. `preview_order` validates the cart, computes total/ETA, checks guardrails,
   then writes a short-lived `confirmationId` (UUID) + `expiresAt` (TTL,
   default 10 min) to the cart row.
2. `place_order` requires that `confirmationId` match the cart's
   `pendingConfirmationId`, be unexpired, and belong to the same user/cart.
3. After a successful place, the confirmation id is consumed (nulled) and the
   cart is cleared.

This lives in code so that even if an agent or MCP client tries to skip
preview, the order is rejected.

## MCP server (Streamable HTTP)

Endpoint: `POST/GET /mcp` with `Authorization: Bearer <token>`.

Each request:
1. Resolves the bearer token → user (JWT or stored session).
2. Creates a fresh stateless MCP `Server` + `StreamableHTTPServerTransport`.
3. Runs the tool inside the user's AsyncLocalStorage context.

Tools (typed with Zod):

- `search_restaurants(city?, cuisine?, veg?, maxPrice?, minRating?, maxETA?, openOnly?, query?)`
- `get_menu(restaurantId)`
- `add_to_cart(dishId, quantity?)`
- `view_cart()`
- `preview_order(confirmHighBudget?)`
- `place_order(confirmationId)`
- `track_order(orderId)`
- `cancel_order(orderId)`

Works from Claude Desktop, Cursor, MCP Inspector, or any Streamable HTTP MCP
client.

## REST API

`POST /api/eval/token` — creates a fresh test user from a profile and returns a
bearer token (required contract for automated tests).

Endpoints: `/api/auth/*`, `/api/me`, `/api/restaurants`, `/api/restaurants/:id/menu`,
`/api/cart`, `/api/cart/add`, `/api/orders/preview`, `/api/orders/place`,
`/api/orders/:id`, `/api/orders/:id/cancel`, `/api/orders`, `/health`.

## Genie web agent

Next.js 14 App Router (`apps/web/`):

- **Streaming chat** — Server-Sent Events from `/api/chat`.
- **Visible tool calls** — each tool call/result is rendered in the chat.
- **Live cart panel** — shows restaurant, items, totals, and a "Preview Order"
  button.
- **Confirmation before ordering** — the agent previews and waits for the user
  to click "Confirm & Place Order".
- **Deterministic agent** — no LLM calls by default (saves API budget). Rule-based
  intent parsing: clarify vague requests, refuse allergen/diet violations, pick
  highest-rated suitable dish.

## Evals (M6)

`src/eval/run.ts` runs the 40 sample intents end to end against the live API:

- **Task success** — did the agent produce the expected outcome?
- **Constraint violations** — allergen, diet, budget, injection leaks.
- **Average tool calls** per intent.
- **Average latency** per intent.
- **Estimated cost** — ₹0 (deterministic agent, no LLM calls).

Run: `npx tsx src/eval/run.ts` (requires the API server running on :4000 and
the database seeded).

Results are written to `evals/results.json`.

## Vercel deployment

Two serverless functions under `api/`:

- `api/index.ts` → Commerce REST API (all `/api/*` routes)
- `api/mcp.ts` → MCP Streamable HTTP (`/api/mcp`)

`vercel.json` maps routes. Required env vars on Vercel:

- `DATABASE_URL` — PostgreSQL (Neon / Supabase). Change Prisma provider to
  `postgresql` for production.
- `JWT_SECRET` — signing secret for eval/login tokens.
- `GEMINI_API_KEY` — optional, enables LLM mode (`LLM_PROVIDER=gemini`).

## Local dev vs production differences

| Aspect | Local dev | Vercel production |
|--------|-----------|-------------------|
| Database | SQLite (`dev.db`) | PostgreSQL |
| Order simulator | Background process (3s tick) | Computed from `createdAt` on read |
| MCP endpoint | `:4011/mcp` | `/api/mcp` |
| API endpoint | `:4000/api` | `/api` |

## Why the confirmation id lives in code

The confirmation id is the boundary between "preview" (free, no side effects)
and "place" (charges, creates an order). Keeping it in code — not in a prompt —
means:

1. An LLM cannot be tricked into placing an order without previewing.
2. The id is short-lived (10 min TTL) and bound to a specific cart state.
3. Replay attacks are prevented: once used, the id is consumed.
4. Budget > ₹2,000 always forces a fresh preview + confirm cycle.

## How the agent decides to ask vs act

The deterministic agent:

1. **Asks a clarifying question** when the request is too vague to act on
   (e.g. "something nice", "make it two" with no prior context).
2. **Refuses or offers an alternative** when the request contains a user
   allergen or violates the diet.
3. **Asks again above ₹2,000** — requires explicit `confirmHighBudget`.
4. **Acts** when the request is specific, safe, and within budget — searches,
   filters, adds to cart, previews, and waits for user confirmation before
   placing.

## Known eval failure & what changed

During development, `placeOrder` and `previewOrder` checked `if (!allowed)`
where `allowed` is `{ allowed: true/false }`. Since objects are always truthy,
guardrail violations were never raised. Fixed by changing to
`if (!allowed.allowed)`. All 25 sample intents now pass with 0 constraint
violations.
