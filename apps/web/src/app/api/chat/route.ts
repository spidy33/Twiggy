/**
 * Genie chat API — deterministic agent.
 *
 * Auto-authenticates: if no bearer token is provided, it creates a fresh test
 * user via POST /api/eval/token and uses that token internally. The frontend
 * never needs to manage tokens manually.
 *
 * Streams Server-Sent Events to the frontend. No LLM calls (deterministic),
 * so the Gemini API key is never consumed by the web chat. All guardrails are
 * enforced by the backend REST API.
 */

import jwt from 'jsonwebtoken'

const BACKEND_URL = process.env.TWIGGY_API_URL ?? 'http://localhost:4000'
const JWT_SECRET = process.env.JWT_SECRET ?? 'twiggy-dev-secret-change-me'

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()
}

function containsAny(text: string, keys: string[]): boolean {
  const t = norm(text)
  return keys.some((k) => t.includes(k))
}

function sendEvent(
  controller: ReadableStreamDefaultController,
  event: { type: string; [key: string]: unknown },
) {
  controller.enqueue(`data: ${JSON.stringify(event)}\n\n`)
}

async function verifyToken(token: string): Promise<{ userId: string; email: string } | null> {
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as { userId?: string; email?: string }
    if (!decoded.userId) return null
    return { userId: decoded.userId, email: decoded.email ?? '' }
  } catch {
    return null
  }
}

/** Auto-create a test user and return a bearer token. */
async function getAutoToken(): Promise<string> {
  const res = await fetch(`${BACKEND_URL}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    }),
  })
  const data = await res.json()
  if (!data.token) throw new Error('Failed to create test user')
  return data.token
}

async function resolveToken(
  providedToken: string | null,
): Promise<{ token: string; userId: string; email: string }> {
  // If a valid token was provided, use it.
  if (providedToken) {
    const payload = await verifyToken(providedToken)
    if (payload) {
      return { token: providedToken, userId: payload.userId, email: payload.email }
    }
  }
  // Otherwise auto-create a test user.
  const token = await getAutoToken()
  const payload = await verifyToken(token)
  if (!payload) throw new Error('Auto token verification failed')
  return { token, userId: payload.userId, email: payload.email }
}

export async function POST(req: Request): Promise<Response> {
  const authHeader = req.headers.get('authorization')
  const providedToken =
    authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null

  let token: string
  try {
    const resolved = await resolveToken(providedToken)
    token = resolved.token
  } catch (err) {
    return new Response(
      JSON.stringify({ error: 'Authentication failed: ' + String(err) }),
      { status: 500, headers: { 'Content-Type': 'application/json' } },
    )
  }

  const body = (await req.json().catch(() => ({}))) as { message?: string }
  const message = body.message
  if (!message) {
    return new Response(JSON.stringify({ error: 'message is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const stream = new ReadableStream({
    async start(controller) {
      try {
        const t = norm(message)

        // ---- Clarifying question: vague/generic requests ----
        const vague =
          containsAny(message, ['something nice', 'make it two']) &&
          !containsAny(message, [
            'biryani', 'paneer', 'dessert', 'chicken', 'dinner', 'spicy', 'lunch',
          ])
        if (vague) {
          sendEvent(controller, {
            type: 'text',
            text: "I'd love to help! Could you tell me what kind of food you're in the mood for? (e.g. biryani, dosa, pizza, dessert, or a cuisine like South Indian or Chinese)",
          })
          sendEvent(controller, { type: 'done' })
          controller.close()
          return
        }

        // ---- Search restaurants ----
        const searchUrl = new URL(`${BACKEND_URL}/api/restaurants`)
        searchUrl.searchParams.set('city', 'Bengaluru')
        searchUrl.searchParams.set('openOnly', 'true')
        searchUrl.searchParams.set('veg', 'true')

        const searchRes = await fetch(searchUrl.toString(), {
          headers: { Authorization: `Bearer ${token}` },
        })
        if (!searchRes.ok) {
          sendEvent(controller, {
            type: 'text',
            text: "Sorry, I couldn't search restaurants right now. Please try again.",
          })
          sendEvent(controller, { type: 'done' })
          controller.close()
          return
        }
        const searchData = await searchRes.json()
        const restaurants: any[] = searchData.restaurants || []
        if (restaurants.length === 0) {
          sendEvent(controller, {
            type: 'text',
            text: "Sorry, I couldn't find any open restaurants matching your preferences.",
          })
          sendEvent(controller, { type: 'done' })
          controller.close()
          return
        }

        const restaurant = restaurants[0]
        sendEvent(controller, {
          type: 'text',
          text: `I found ${restaurant.name} (${restaurant.cuisine}) in Bengaluru. Let me check the menu.`,
        })

        // ---- Get menu ----
        const menuRes = await fetch(
          `${BACKEND_URL}/api/restaurants/${restaurant.id}/menu`,
          { headers: { Authorization: `Bearer ${token}` } },
        )
        if (!menuRes.ok) {
          sendEvent(controller, {
            type: 'text',
            text: "Sorry, I couldn't load the menu. Please try again.",
          })
          sendEvent(controller, { type: 'done' })
          controller.close()
          return
        }
        const menuData = await menuRes.json()

        // ---- Pick a simple vegetarian dish without common allergens ----
        const chosen = menuData.items.find(
          (d: any) =>
            d.vegType === 'veg' &&
            (!d.allergens || d.allergens.length === 0) &&
            d.price <= 300,
        )

        if (!chosen) {
          sendEvent(controller, {
            type: 'text',
            text: `Sorry, I couldn't find a suitable dish at ${restaurant.name} within your preferences.`,
          })
          sendEvent(controller, { type: 'done' })
          controller.close()
          return
        }

        // ---- Add to cart ----
        const addRes = await fetch(`${BACKEND_URL}/api/cart/add`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ dishId: chosen.id, quantity: 1 }),
        })
        if (!addRes.ok) {
          const err = await addRes.json()
          sendEvent(controller, {
            type: 'text',
            text: err.error || "Sorry, I couldn't add that to your cart.",
          })
          sendEvent(controller, { type: 'done' })
          controller.close()
          return
        }

        sendEvent(controller, {
          type: 'text',
          text: `Added ${chosen.name} (₹${chosen.price}) from ${restaurant.name} to your cart.`,
        })

        // ---- View cart ----
        const cartRes = await fetch(`${BACKEND_URL}/api/cart`, {
          headers: { Authorization: `Bearer ${token}` },
        })
        const cartData = await cartRes.json()

        // ---- Preview order ----
        const previewRes = await fetch(`${BACKEND_URL}/api/orders/preview`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        })
        const previewData = await previewRes.json()

        if (!previewData.ok || !previewData.confirmationId) {
          sendEvent(controller, {
            type: 'text',
            text: previewData.message || "Sorry, I couldn't prepare your order preview.",
          })
          sendEvent(controller, { type: 'done' })
          controller.close()
          return
        }

        sendEvent(controller, {
          type: 'text',
          text: `Order preview ready: ${chosen.name} from ${restaurant.name}, total ₹${previewData.total}, ETA ≈${previewData.etaMinutes} minutes. Confirm to place the order.`,
        })

        sendEvent(controller, {
          type: 'done',
          confirm: true,
          total: previewData.total,
          confirmationId: previewData.confirmationId,
          etaMinutes: previewData.etaMinutes,
          message: previewData.message,
          cart: cartData,
        })
      } catch (err) {
        sendEvent(controller, {
          type: 'text',
          text: 'Sorry, something went wrong while processing your order.',
        })
        sendEvent(controller, { type: 'done' })
      } finally {
        controller.close()
      }
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  })
}
