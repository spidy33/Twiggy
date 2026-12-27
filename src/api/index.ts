/**
 * Twiggy Commerce REST API — raw Node HTTP server.
 *
 * Same endpoints as the Express version but implemented on raw `http` so it
 * behaves identically on localhost AND on Vercel (no Express path-prefix
 * surprises with serverless rewrites).
 *
 * Endpoints:
 *   POST  /api/eval/token   { diet, allergens, city, budget }  -> { token }
 *   POST  /api/auth/signup
 *   POST  /api/auth/login
 *   GET   /api/me
 *   GET   /api/restaurants?city=&cuisine=&veg=&maxPrice=&minRating=&maxETA=&openOnly=&q=
 *   GET   /api/restaurants/:id/menu
 *   GET   /api/cart
 *   POST  /api/cart/add     { dishId, quantity? }
 *   DELETE /api/cart
 *   POST  /api/orders/preview  { confirmHighBudget? }
 *   POST  /api/orders/place    { confirmationId }
 *   GET   /api/orders/:id
 *   POST  /api/orders/:id/cancel
 *   GET   /api/orders?limit=
 *   GET   /health
 *
 * Auth: Bearer JWT (eval/token + signup/login) or stored session token.
 */

import { loadEnv } from '../shared/env'
loadEnv()

import * as http from 'http'
import * as url from 'url'
import { prisma } from '../shared/db'
import { hashPassword, comparePassword, signToken, bearerTokenFromAuthHeader } from '../shared/auth'
import {
  resolveUser,
  searchRestaurants,
  getMenu,
  addToCart,
  viewCart,
  clearCart,
  previewOrder,
  placeOrder,
  trackOrder,
  cancelOrder,
  recentOrders,
  ServiceError,
  AuthedUser,
} from '../shared/services'

const PORT = Number(process.env.PORT ?? 4000)

// ------------------------------------------------------------------ //
// Helpers
// ------------------------------------------------------------------ //

function send(res: http.ServerResponse, status: number, body: unknown) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  })
  res.end(payload)
}

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    let data = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => (data += chunk))
    req.on('end', () => {
      if (!data) return resolve(null)
      try {
        resolve(JSON.parse(data))
      } catch {
        resolve(null) // invalid JSON → caller handles missing fields
      }
    })
    req.on('error', () => resolve(null))
  })
}

type RouteHandler = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  user?: AuthedUser,
  params?: Record<string, string>,
) => Promise<void> | void

interface MatchedRoute {
  handler: RouteHandler
  params: Record<string, string>
  auth: boolean
}

/* ------------------------------------------------------------------ */
/* Auth middleware                                                    */
/* ------------------------------------------------------------------ */

async function authenticate(
  req: http.IncomingMessage,
): Promise<{ user: AuthedUser } | { error: string; status: number }> {
  const token = bearerTokenFromAuthHeader(req.headers.authorization)
  return resolveUser(token)
}

/* ------------------------------------------------------------------ */
/* Route handlers                                                     */
/* ------------------------------------------------------------------ */

async function handleEvalToken(
  req: http.IncomingMessage,
  res: http.ServerResponse,
) {
  const body = (await readBody(req)) as {
    diet?: string
    allergens?: unknown
    city?: string
    budget?: number
    address?: string
    lat?: number
    lng?: number
  } | null
  const { diet, allergens, city, budget, address, lat, lng } = body ?? {}

  const validDiets = ['veg', 'non-veg', 'nonveg', 'jain', 'eggetarian']
  if (!diet || !validDiets.includes(diet)) {
    return send(res, 400, {
      error: 'diet must be one of veg, non-veg, jain, eggetarian',
    })
  }
  // Normalise "nonveg" -> "non-veg" for storage consistency.
  const normalizedDiet = diet === 'nonveg' ? 'non-veg' : diet
  if (!city || typeof city !== 'string') {
    return send(res, 400, { error: 'city is required' })
  }
  if (!Array.isArray(allergens)) {
    return send(res, 400, { error: 'allergens must be an array' })
  }

  const email = `eval_${Date.now()}_${Math.random().toString(36).slice(2, 10)}@twiggy.test`
  const passwordHash = await hashPassword('eval-token')

  const user = await prisma.user.create({
    data: {
      email,
      passwordHash,
      name: 'Eval User',
      city,
      diet: normalizedDiet,
      allergens: JSON.stringify(allergens ?? []),
      defaultBudget: typeof budget === 'number' ? budget : 500,
      address: typeof address === 'string' ? address : '',
      addressLat: typeof lat === 'number' && Number.isFinite(lat) ? lat : null,
      addressLng: typeof lng === 'number' && Number.isFinite(lng) ? lng : null,
    },
  })

  const token = signToken({ userId: user.id, email: user.email })
  return send(res, 200, {
    token,
    userId: user.id,
    profile: { diet, allergens, city, budget, address, lat, lng },
  })
}

async function handleSignup(
  req: http.IncomingMessage,
  res: http.ServerResponse,
) {
  const body = (await readBody(req)) as {
    email?: string
    password?: string
    name?: string
    city?: string
    diet?: string
    allergens?: string[]
    defaultBudget?: number
    address?: string
  } | null
  const { email, password, name, city, diet, allergens, defaultBudget, address } =
    body ?? {}
  if (!email || !password) {
    return send(res, 400, { error: 'email and password are required' })
  }
  const existing = await prisma.user.findUnique({ where: { email } })
  if (existing) {
    return send(res, 409, { error: 'Email already registered' })
  }
  const passwordHash = await hashPassword(password)
  const user = await prisma.user.create({
    data: {
      email,
      passwordHash,
      name,
      city: city ?? 'Bengaluru',
      diet: (diet ?? 'veg') as any,
      allergens: JSON.stringify(allergens ?? []),
      defaultBudget: defaultBudget ?? 500,
      address: address ?? null,
    },
  })
  const token = signToken({ userId: user.id, email: user.email })
  return send(res, 200, {
    token,
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      city: user.city,
    },
  })
}

async function handleLogin(
  req: http.IncomingMessage,
  res: http.ServerResponse,
) {
  const body = (await readBody(req)) as { email?: string; password?: string } | null
  const { email, password } = body ?? {}
  const user = await prisma.user.findUnique({ where: { email } })
  if (!user) {
    return send(res, 401, { error: 'Invalid credentials' })
  }
  const ok = await comparePassword(password, user.passwordHash)
  if (!ok) {
    return send(res, 401, { error: 'Invalid credentials' })
  }
  const token = signToken({ userId: user.id, email: user.email })
  return send(res, 200, {
    token,
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      city: user.city,
    },
  })
}

async function handleMe(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  user: AuthedUser,
) {
  return send(res, 200, { user })
}

async function handleRestaurants(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  user: AuthedUser,
) {
  const parsed = url.parse(req.url ?? '', true)
  const q = parsed.query as Record<string, string | string[] | undefined>
  const filters: any = {}
  if (q.city) filters.city = String(q.city)
  if (q.cuisine) filters.cuisine = String(q.cuisine)
  if (q.veg !== undefined) filters.veg = String(q.veg) === 'true'
  if (q.maxPrice) filters.maxPrice = Number(q.maxPrice)
  if (q.minRating) filters.minRating = Number(q.minRating)
  if (q.maxETA) filters.maxETA = Number(q.maxETA)
  if (q.openOnly !== undefined) filters.openOnly = String(q.openOnly) === 'true'
  if (q.q) filters.query = String(q.q)

  try {
    const results = await searchRestaurants(user, filters)
    return send(res, 200, { restaurants: results })
  } catch (err) {
    return send(res, 500, { error: 'Search failed' })
  }
}

async function handleMenu(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  params: Record<string, string>,
) {
  try {
    const menu = await getMenu(params.id)
    return send(res, 200, menu)
  } catch (err) {
    if (err instanceof ServiceError) {
      return send(res, err.status, { error: err.message })
    }
    return send(res, 500, { error: 'Failed to load menu' })
  }
}

async function handleCartGet(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  user: AuthedUser,
) {
  const { cart } = await viewCart(user)
  return send(res, 200, cart)
}

async function handleCartAdd(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  user: AuthedUser,
) {
  const body = (await readBody(req)) as { dishId?: string; quantity?: number } | null
  const { dishId, quantity } = body ?? {}
  if (!dishId) {
    return send(res, 400, { error: 'dishId is required' })
  }
  try {
    const { cart, added } = await addToCart(user, dishId, quantity ?? 1)
    return send(res, 200, { cart, added })
  } catch (err) {
    if (err instanceof ServiceError) {
      return send(res, err.status, { error: err.message, reason: err.code })
    }
    console.error('add_to_cart error:', err)
    return send(res, 500, { error: 'Failed to add to cart' })
  }
}

async function handleCartDelete(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  user: AuthedUser,
) {
  await clearCart(user)
  return send(res, 200, { ok: true })
}

async function handleOrdersPreview(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  user: AuthedUser,
) {
  const body = (await readBody(req)) as { confirmHighBudget?: boolean } | null
  try {
    const preview = await previewOrder(user, {
      confirmHighBudget: body?.confirmHighBudget,
    })
    return send(res, 200, preview)
  } catch (err) {
    if (err instanceof ServiceError) {
      return send(res, err.status, { error: err.message, reason: err.code })
    }
    return send(res, 500, { error: 'Preview failed' })
  }
}

async function handleOrdersPlace(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  user: AuthedUser,
) {
  const body = (await readBody(req)) as { confirmationId?: string } | null
  const { confirmationId } = body ?? {}
  if (!confirmationId) {
    return send(res, 400, { error: 'confirmationId is required' })
  }
  try {
    const order = await placeOrder(user, confirmationId)
    return send(res, 200, order)
  } catch (err) {
    if (err instanceof ServiceError) {
      return send(res, err.status, { error: err.message, reason: err.code })
    }
    return send(res, 500, { error: 'Place order failed' })
  }
}

async function handleOrderTrack(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  user: AuthedUser,
  params: Record<string, string>,
) {
  try {
    const view = await trackOrder(user, params.id)
    return send(res, 200, view)
  } catch (err) {
    if (err instanceof ServiceError) {
      return send(res, err.status, { error: err.message })
    }
    return send(res, 500, { error: 'Track order failed' })
  }
}

async function handleOrderCancel(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  user: AuthedUser,
  params: Record<string, string>,
) {
  try {
    const result = await cancelOrder(user, params.id)
    return send(res, 200, result)
  } catch (err) {
    if (err instanceof ServiceError) {
      return send(res, err.status, { error: err.message })
    }
    return send(res, 500, { error: 'Cancel order failed' })
  }
}

async function handleOrdersList(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  user: AuthedUser,
) {
  const parsed = url.parse(req.url ?? '', true)
  const q = parsed.query as Record<string, string | string[] | undefined>
  const limit = Number(q.limit ?? 10)
  const orders = await recentOrders(user, limit)
  return send(res, 200, { orders })
}

/* ------------------------------------------------------------------ */
/* Route table                                                        */
/* ------------------------------------------------------------------ */

const ROUTES: Array<{
  method: string
  pattern: RegExp
  handler: RouteHandler
  auth: boolean
}> = [
  // Auth / eval
  { method: 'POST', pattern: /^\/api\/eval\/token\/?$/, handler: handleEvalToken, auth: false },
  { method: 'POST', pattern: /^\/api\/auth\/signup\/?$/, handler: handleSignup, auth: false },
  { method: 'POST', pattern: /^\/api\/auth\/login\/?$/, handler: handleLogin, auth: false },
  { method: 'GET', pattern: /^\/api\/me\/?$/, handler: handleMe, auth: true },

  // Restaurants
  { method: 'GET', pattern: /^\/api\/restaurants\/?$/, handler: handleRestaurants, auth: true },
  {
    method: 'GET',
    pattern: /^\/api\/restaurants\/([^\/]+)\/menu\/?$/,
    handler: (req, res, user, params) => handleMenu(req, res, params),
    auth: true,
  },

  // Cart
  { method: 'GET', pattern: /^\/api\/cart\/?$/, handler: handleCartGet, auth: true },
  { method: 'POST', pattern: /^\/api\/cart\/add\/?$/, handler: handleCartAdd, auth: true },
  { method: 'DELETE', pattern: /^\/api\/cart\/?$/, handler: handleCartDelete, auth: true },

  // Orders
  {
    method: 'POST',
    pattern: /^\/api\/orders\/preview\/?$/,
    handler: handleOrdersPreview,
    auth: true,
  },
  {
    method: 'POST',
    pattern: /^\/api\/orders\/place\/?$/,
    handler: handleOrdersPlace,
    auth: true,
  },
  {
    method: 'GET',
    pattern: /^\/api\/orders\/([^\/]+)\/?$/,
    handler: (req, res, user, params) => handleOrderTrack(req, res, user, params),
    auth: true,
  },
  {
    method: 'POST',
    pattern: /^\/api\/orders\/([^\/]+)\/cancel\/?$/,
    handler: (req, res, user, params) => handleOrderCancel(req, res, user, params),
    auth: true,
  },
  { method: 'GET', pattern: /^\/api\/orders\/?$/, handler: handleOrdersList, auth: true },

  // Health
  { method: 'GET', pattern: /^\/health\/?$/, handler: (_req, res) => send(res, 200, { ok: true }), auth: false },
]

/* ------------------------------------------------------------------ */
/* Router                                                             */
/* ------------------------------------------------------------------ */

function matchRoute(
  method: string,
  pathname: string,
): { handler: RouteHandler; params: Record<string, string>; auth: boolean } | null {
  for (const route of ROUTES) {
    if (route.method !== method) continue
    const m = pathname.match(route.pattern)
    if (m) {
      const params: Record<string, string> = {}
      route.pattern.lastIndex = 0
      // Single-capture routes (restaurant id, order id) are exposed as params.id
      if (m.length === 2) params.id = m[1]
      return { handler: route.handler, params, auth: route.auth }
    }
  }
  return null
}

async function handler(req: http.IncomingMessage, res: http.ServerResponse) {
  // CORS preflight
  if (req.method === 'OPTIONS') {
    return send(res, 204, {})
  }

  const parsed = url.parse(req.url ?? '', true)
  let pathname = parsed.pathname ?? '/'
  // Normalise path so the same code works on localhost (/api/...) and on
  // Vercel, where the function may receive either /api/x or /x depending on
  // how rewrites map the serverless function.
  if (!pathname.startsWith('/api') && pathname !== '/health') {
    pathname = '/api' + pathname
  }
  const method = req.method ?? 'GET'

  const match = matchRoute(method, pathname)
  if (!match) {
    return send(res, 404, { error: 'Not found' })
  }

  // Auth
  try {
    if (match.auth) {
      const result = await authenticate(req)
      if ('error' in result) {
        return send(res, result.status, { error: result.error })
      }
      await match.handler(req, res, result.user, match.params)
    } else {
      await match.handler(req, res, undefined, match.params)
    }
  } catch (err) {
    // Never let an unhandled error drop the connection.
    // eslint-disable-next-line no-console
    console.error('Unhandled route error:', err)
    return send(res, 500, { error: 'Internal server error' })
  }
}

/* ------------------------------------------------------------------ */
/* Start (local dev)                                                  */
/* ------------------------------------------------------------------ */

if (process.env.VERCEL !== '1' && !module.parent) {
  const server = http.createServer(handler)
  server.listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(`Twiggy Commerce API listening on http://localhost:${PORT}`)
  })
}

export { handler }
export default handler
