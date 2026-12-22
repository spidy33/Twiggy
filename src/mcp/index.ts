/**
 * Twiggy MCP server — remote (Streamable HTTP), authenticated per user.
 *
 * Endpoint: POST/GET /mcp  with Authorization: Bearer <token>
 *
 * Tools (typed Zod schemas):
 *   search_restaurants, get_menu, add_to_cart, view_cart,
 *   preview_order, place_order, track_order, cancel_order
 *
 * Auth: bearer token resolved to a user; every tool runs as that user.
 * Guardrails (M5) are enforced in the shared service layer — the MCP server
 * never bypasses them.
 *
 * Each HTTP request gets a fresh stateless MCP server + transport. This is
 * safe on serverless platforms (Vercel) where long-lived connections don't
 * exist, and works from Claude Desktop, Cursor and MCP Inspector.
 */

import { loadEnv } from '../shared/env'
loadEnv()

import express from 'express'
import cors from 'cors'
import { bearerTokenFromAuthHeader } from '../shared/auth'
import { resolveUser } from '../shared/services'

import {
  Server,
  type CallToolRequest,
  type CallToolRequestSchema,
  type ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'

import {
  searchRestaurants,
  getMenu,
  addToCart,
  viewCart,
  previewOrder,
  placeOrder,
  trackOrder,
  cancelOrder,
} from '../shared/services'

const app = express()
const PORT = Number(process.env.MCP_PORT ?? 4011)

app.use(cors({ origin: true, credentials: true }))
app.use(express.json())

/* ------------------------------------------------------------------ */
/* Normalise /api/mcp -> /mcp for Vercel                              */
/* ------------------------------------------------------------------ */

app.use((req, res, next) => {
  if (req.url.startsWith('/api/mcp')) {
    req.url = '/mcp' + req.url.slice('/api/mcp'.length)
  }
  next()
})

/* ------------------------------------------------------------------ */
/* Tool input schemas (typed with Zod)                                */
/* ------------------------------------------------------------------ */

const SearchRestaurantsSchema = z.object({
  city: z.string().optional(),
  cuisine: z.string().optional(),
  veg: z.boolean().optional(),
  maxPrice: z.number().int().min(1).max(4).optional(),
  minRating: z.number().min(0).max(5).optional(),
  maxETA: z.number().int().positive().optional(),
  openOnly: z.boolean().optional().default(true),
  query: z.string().optional(),
})

const GetMenuSchema = z.object({
  restaurantId: z.string().min(1),
})

const AddToCartSchema = z.object({
  dishId: z.string().min(1),
  quantity: z.number().int().min(1).max(50).optional().default(1),
})

const PreviewOrderSchema = z.object({
  confirmHighBudget: z.boolean().optional().default(false),
})

const PlaceOrderSchema = z.object({
  confirmationId: z.string().min(1),
})

const TrackOrderSchema = z.object({
  orderId: z.string().min(1),
})

const CancelOrderSchema = z.object({
  orderId: z.string().min(1),
})

/* ------------------------------------------------------------------ */
/* Build a fresh stateless MCP server for a given user                */
/* ------------------------------------------------------------------ */

type AuthedUserLike = {
  id: string
  email: string
  name: string | null
  city: string
  diet: string
  allergens: string[]
  defaultBudget: number | null
  address: string | null
  addressLat: number | null
  addressLng: number | null
}

function toUserLike(u: AuthedUserLike) {
  return {
    id: u.id,
    email: u.email,
    name: null,
    city: u.city,
    diet: u.diet,
    allergens: u.allergens,
    defaultBudget: u.defaultBudget,
    address: u.address,
    addressLat: u.addressLat,
    addressLng: u.addressLng,
  }
}

function buildMcpServer(user: AuthedUserLike): Server {
  const server = new Server(
    { name: 'twiggy-genie-mcp', version: '1.0.0' },
    { capabilities: { tools: {} } },
  )

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: [
        {
          name: 'search_restaurants',
          description:
            'Search Twiggy restaurants. Filters: city, cuisine, veg (serves vegetarian dishes), maxPrice (price_band 1-4), minRating, maxETA (minutes), openOnly, query. Returns ETA per restaurant.',
          inputSchema: SearchRestaurantsSchema.jsonSchema(),
        },
        {
          name: 'get_menu',
          description: "Get a restaurant's menu (dishes with allergens, spice, price, prep time).",
          inputSchema: GetMenuSchema.jsonSchema(),
        },
        {
          name: 'add_to_cart',
          description:
            'Add a dish to the user\u2019s cart (one restaurant per cart). Enforces allergens + diet.',
          inputSchema: AddToCartSchema.jsonSchema(),
        },
        {
          name: 'view_cart',
          description: 'View the user\u2019s current cart with totals.',
          inputSchema: z.object({}).jsonSchema(),
        },
        {
          name: 'preview_order',
          description:
            'Preview and confirm an order before placing. Issues a short-lived confirmation id (required by place_order). Asks again above \u20b92,000 unless confirmHighBudget is true.',
          inputSchema: PreviewOrderSchema.jsonSchema(),
        },
        {
          name: 'place_order',
          description:
            "Place an order using a valid, unexpired confirmation id from preview_order. Never succeeds without one.",
          inputSchema: PlaceOrderSchema.jsonSchema(),
        },
        {
          name: 'track_order',
          description: 'Track an order by id (status PLACED -> DELIVERED).',
          inputSchema: TrackOrderSchema.jsonSchema(),
        },
        {
          name: 'cancel_order',
          description: 'Cancel an order (only PLACED or ACCEPTED).',
          inputSchema: CancelOrderSchema.jsonSchema(),
        },
      ],
    }
  })

  const run = async (name: string, args: unknown) => {
    const u = toUserLike(user)
    switch (name) {
      case 'search_restaurants': {
        const parsed = SearchRestaurantsSchema.parse(args)
        const results = await searchRestaurants(u, parsed)
        return {
          ok: true,
          count: results.length,
          restaurants: results.map((r) => ({
            id: r.id,
            name: r.name,
            city: r.city,
            cuisine: r.cuisine,
            rating: r.rating,
            priceBand: r.priceBand,
            isOpen: r.isOpen,
            etaMinutes: r.etaMinutes,
            travelMinutes: r.travelMinutes,
            dishCount: r.dishCount,
          })),
        }
      }
      case 'get_menu': {
        const parsed = GetMenuSchema.parse(args)
        return await getMenu(parsed.restaurantId)
      }
      case 'add_to_cart': {
        const parsed = AddToCartSchema.parse(args)
        const { cart, added } = await addToCart(u, parsed.dishId, parsed.quantity)
        return {
          ok: true,
          added: { id: added.id, name: added.name, price: added.price, quantity: parsed.quantity },
          cart: {
            id: cart.id,
            restaurantId: cart.restaurantId,
            restaurantName: cart.restaurantName,
            itemCount: cart.itemCount,
            total: cart.total,
          },
        }
      }
      case 'view_cart': {
        const { cart } = await viewCart(u)
        return cart
      }
      case 'preview_order': {
        const parsed = PreviewOrderSchema.parse(args)
        return await previewOrder(u, { confirmHighBudget: parsed.confirmHighBudget })
      }
      case 'place_order': {
        const parsed = PlaceOrderSchema.parse(args)
        return await placeOrder(u, parsed.confirmationId)
      }
      case 'track_order': {
        const parsed = TrackOrderSchema.parse(args)
        return await trackOrder(u, parsed.orderId)
      }
      case 'cancel_order': {
        const parsed = CancelOrderSchema.parse(args)
        return await cancelOrder(u, parsed.orderId)
      }
      default:
        throw new Error(`Unknown tool: ${name}`)
    }
  }

  server.setRequestHandler(CallToolRequestSchema, async (request: CallToolRequest) => {
    const { name, arguments: args } = request.params
    try {
      const result = await run(name, args)
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ error: message }, null, 2) }],
      }
    }
  })

  return server
}

/* ------------------------------------------------------------------ */
/* HTTP endpoint                                                      */
/* ------------------------------------------------------------------ */

async function mcpAuthMiddleware(
  req: express.Request,
  res: express.Response,
): Promise<void> {
  const token = bearerTokenFromAuthHeader(req.headers.authorization)
  if (!token) {
    res.status(401).json({ error: 'Missing bearer token' })
    return
  }

  const result = await resolveUser(token)
  if ('error' in result) {
    res.status(result.status).json({ error: result.error })
    return
  }
  const user = result.user

  // Fresh stateless server + transport per request.
  const server = buildMcpServer(user)
  const transport = new StreamableHTTPServerTransport({
    sessionId: undefined,
  })
  await server.connect(transport)
  await transport.handleRequest(req, res)
}

app.all('/mcp', mcpAuthMiddleware)

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'twiggy-mcp', time: new Date().toISOString() })
})

if (process.env.VERCEL !== '1' && !module.parent) {
  app.listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(`Twiggy MCP server listening on http://localhost:${PORT}/mcp`)
  })
}

export default app
