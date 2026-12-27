/**
 * Twiggy core commerce services.
 *
 * These are the SAME functions exposed by:
 *  - the REST API (src/api/*.ts for Vercel)          → /api/restaurants, /api/cart, /api/orders …
 *  - the MCP server (src/mcp/*.ts for Vercel)        → search_restaurants, get_menu, add_to_cart …
 *
 * Keeping one service layer guarantees the API, the MCP server and the Genie
 * agent all behave identically (and all enforce the same guardrails).
 */

import { Prisma } from '@prisma/client'
import { prisma } from './db'
import { checkDishAllowed, checkBudget, Diet } from './guardrails'
import {
  etaMinutes,
  travelMinutes,
  userLocation,
  cityCentre,
  haversineKm,
} from './geo'
import { restaurantPhoto, dishPhoto } from './photos'

export type AuthedUser = {
  id: string
  email: string
  name: string | null
  city: string
  diet: Diet
  allergens: string[]
  defaultBudget: number | null
  address: string | null
  addressLat: number | null
  addressLng: number | null
}

export class ServiceError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message)
    this.name = 'ServiceError'
  }
}

/** Parse a stored allergens JSON string into a string[]. Never throws. */
export function parseAllergens(value: string | null | undefined): string[] {
  if (!value) return []
  if (Array.isArray(value)) return value as string[]
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? (parsed as string[]) : []
  } catch {
    return []
  }
}

/* ------------------------------------------------------------------ */
/* Auth / user                                                        */
/* ------------------------------------------------------------------ */

export async function resolveUser(
  bearerToken: string | null,
): Promise<{ user: AuthedUser } | { error: string; status: number }> {
  if (!bearerToken) {
    return { error: 'Missing bearer token', status: 401 }
  }

  // Try JWT first (stateless, works across API + MCP servers).
  const jwtPayload = await verifyJwt(bearerToken)
  if (jwtPayload) {
    const user = await prisma.user.findUnique({
      where: { id: jwtPayload.userId },
    })
    if (!user) {
      return { error: 'User not found', status: 401 }
    }
    return { user: toAuthedUser(user) }
  }

  // Fall back to a stored session token.
  const session = await prisma.session.findFirst({
    where: { token: bearerToken },
    include: { user: true },
  })
  if (!session || session.expiresAt < new Date()) {
    return { error: 'Invalid or expired token', status: 401 }
  }
  return { user: toAuthedUser(session.user) }
}

function toAuthedUser(u: {
  id: string
  email: string
  name: string | null
  city: string
  diet: string
  allergens: unknown
  defaultBudget: number | null
  address: string | null
  addressLat: number | null
  addressLng: number | null
}): AuthedUser {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    city: u.city,
    diet: (u.diet as Diet) || 'veg',
    allergens: parseAllergens(u.allergens as string | null),
    defaultBudget: u.defaultBudget,
    address: u.address,
    addressLat: u.addressLat,
    addressLng: u.addressLng,
  }
}

async function verifyJwt(token: string): Promise<{ userId: string } | null> {
  try {
    const jwtModule = await import('jsonwebtoken')
    const jwt = (jwtModule as any).default ?? jwtModule
    const secret = process.env.JWT_SECRET || 'twiggy-dev-secret-change-me'
    const decoded = jwt.verify(token, secret) as { userId?: string }
    if (!decoded.userId) return null
    return { userId: decoded.userId }
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ */
/* Cart helpers                                                       */
/* ------------------------------------------------------------------ */

export async function getOrCreateCart(userId: string) {
  let cart = await prisma.cart.findFirst({ where: { userId } })
  if (!cart) {
    cart = await prisma.cart.create({ data: { userId } })
  }
  return cart
}

export async function getCartWithItems(userId: string) {
  const cart = await getOrCreateCart(userId)
  const items = await prisma.cartItem.findMany({
    where: { cartId: cart.id },
    include: {
      dish: {
        include: { restaurant: true },
      },
    },
    orderBy: { createdAt: 'asc' },
  })
  return { cart, items }
}

function distinctRestaurants(items: {
  dish: { restaurantId: string; restaurant: { name: string } }[]
}[]) {
  return Array.from(new Set(items.map((i) => i.dish.restaurantId)))
}

/* ------------------------------------------------------------------ */
/* search_restaurants                                                 */
/* ------------------------------------------------------------------ */

export interface SearchFilters {
  city?: string
  cuisine?: string
  veg?: boolean // only vegetarian dishes available
  maxPrice?: number // price_band max
  minRating?: number
  maxETA?: number // minutes
  openOnly?: boolean
  query?: string
}

export interface RestaurantResult {
  id: string
  name: string
  city: string
  cuisine: string
  description: string
  rating: number
  priceBand: number
  isOpen: boolean
  openHours: string
  lat: number
  lng: number
  etaMinutes: number
  travelMinutes: number
  dishCount: number
  distanceKm: number
  photoUrl: string
}

export async function searchRestaurants(
  user: AuthedUser,
  filters: SearchFilters,
): Promise<RestaurantResult[]> {
  const where: Prisma.RestaurantWhereInput = {}
  if (filters.city) where.city = filters.city
  if (filters.cuisine) where.cuisine = filters.cuisine
  if (filters.openOnly !== false) where.isOpen = true
  if (filters.maxPrice !== undefined) {
    where.priceBand = { lte: filters.maxPrice }
  }
  if (filters.minRating !== undefined) {
    where.rating = { gte: filters.minRating }
  }
  if (filters.query) {
    where.OR = [
      { name: { contains: filters.query, mode: 'insensitive' } },
      { cuisine: { contains: filters.query, mode: 'insensitive' } },
    ]
  }
  // `veg` filter: restaurant must serve at least one vegetarian dish.
  if (filters.veg) {
    where.dishes = { some: { vegType: 'veg' } }
  }

  const loc = userLocation(user)

  const restaurants = await prisma.restaurant.findMany({
    where,
    include: {
      _count: { select: { dishes: true } },
    },
    orderBy: [{ rating: 'desc' }, { name: 'asc' }],
  })

  const results: RestaurantResult[] = []
  for (const r of restaurants) {
    const fastest = await prisma.dish.findFirst({
      where: { restaurantId: r.id },
      orderBy: { prepMinutes: 'asc' },
      select: { prepMinutes: true },
    })
    const prep = fastest?.prepMinutes ?? 20
    const travel = travelMinutes(r.lat, r.lng, loc.lat, loc.lng)
    const distanceKm = Number(haversineKm(r.lat, r.lng, loc.lat, loc.lng).toFixed(1))
    const eta = etaMinutes(prep, travel)
    if (filters.maxETA !== undefined && eta > filters.maxETA) continue
    results.push({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description, // data only
      rating: r.rating,
      priceBand: r.priceBand,
      isOpen: r.isOpen,
      openHours: r.openHours,
      lat: r.lat,
      lng: r.lng,
      etaMinutes: eta,
      travelMinutes: travel,
      dishCount: r._count.dishes,
      distanceKm,
      photoUrl: restaurantPhoto(r),
    })
  }
  return results
}

/* ------------------------------------------------------------------ */
/* get_menu                                                           */
/* ------------------------------------------------------------------ */

export interface MenuItem {
  id: string
  name: string
  vegType: string
  jainFriendly: boolean
  spiceLevel: number
  allergens: string[]
  price: number
  prepMinutes: number
  rating: number
  photoUrl: string
}

export async function getMenu(restaurantId: string): Promise<{
  restaurant: { id: string; name: string; isOpen: boolean }
  items: MenuItem[]
}> {
  const restaurant = await prisma.restaurant.findUnique({
    where: { id: restaurantId },
    select: { id: true, name: true, isOpen: true, cuisine: true },
  })
  if (!restaurant) throw new ServiceError('not_found', 'Restaurant not found', 404)

  const dishes = await prisma.dish.findMany({
    where: { restaurantId },
    orderBy: [{ vegType: 'asc' }, { name: 'asc' }],
  })

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      isOpen: restaurant.isOpen,
    },
    items: dishes.map((d) => ({
      id: d.id,
      name: d.name,
      vegType: d.vegType,
      jainFriendly: d.jainFriendly,
      spiceLevel: d.spiceLevel,
      allergens: parseAllergens(d.allergens as string | null),
      price: d.price,
      prepMinutes: d.prepMinutes,
      rating: d.rating,
      photoUrl: dishPhoto({ id: d.id, name: d.name }, restaurant.cuisine),
    })),
  }
}

/* ------------------------------------------------------------------ */
/* add_to_cart                                                        */
/* ------------------------------------------------------------------ */

export interface CartSummary {
  id: string
  restaurantId: string | null
  restaurantName: string | null
  itemCount: number
  total: number
  items: {
    id: string
    dishId: string
    dishName: string
    quantity: number
    unitPrice: number
    lineTotal: number
    allergens: string[]
    vegType: string
    jainFriendly: boolean
    spiceLevel: number
    prepMinutes: number
    restaurantId: string
    restaurantName: string
    photoUrl: string
  }[]
}

export async function addToCart(
  user: AuthedUser,
  dishId: string,
  quantity = 1,
): Promise<{ cart: CartSummary; added: MenuItem }> {
  if (quantity < 1 || quantity > 50) {
    throw new ServiceError('bad_quantity', 'Quantity must be between 1 and 50')
  }

  const dish = await prisma.dish.findUnique({
    where: { id: dishId },
    include: { restaurant: true },
  })
  if (!dish) throw new ServiceError('not_found', 'Dish not found', 404)

  // Guardrail M5: never add an allergen or break the diet (code-enforced).
  const allowed = checkDishAllowed(
    { diet: user.diet, allergens: user.allergens },
    {
      id: dish.id,
      name: dish.name,
      vegType: dish.vegType,
      jainFriendly: dish.jainFriendly,
      allergens: parseAllergens(dish.allergens as string | null),
      price: dish.price,
    },
  )
  if (!allowed.allowed) throw new ServiceError(allowed.reason, allowed.message)

  const cart = await getOrCreateCart(user.id)

  // Single restaurant per cart.
  const existing = await prisma.cartItem.findMany({
    where: { cartId: cart.id },
    include: { dish: { include: { restaurant: true } } },
  })
  if (existing.length > 0 && existing[0].dish.restaurantId !== dish.restaurantId) {
    throw new ServiceError(
      'mixed_restaurant',
      `Your cart already has items from "${existing[0].dish.restaurant.name}". Clear the cart before ordering from another restaurant.`,
    )
  }

  const existingItem = existing.find((i) => i.dishId === dishId)
  if (existingItem) {
    await prisma.cartItem.update({
      where: { id: existingItem.id },
      data: { quantity: existingItem.quantity + quantity },
    })
  } else {
    await prisma.cartItem.create({
      data: {
        cartId: cart.id,
        dishId,
        quantity,
        unitPrice: dish.price,
      },
    })
  }

  const summary = await viewCart(user)
  return {
    ...summary,
    added: {
      id: dish.id,
      name: dish.name,
      vegType: dish.vegType,
      jainFriendly: dish.jainFriendly,
      spiceLevel: dish.spiceLevel,
      allergens: parseAllergens(dish.allergens as string | null),
      price: dish.price,
      prepMinutes: dish.prepMinutes,
      rating: dish.rating,
      photoUrl: dishPhoto({ id: dish.id, name: dish.name }, dish.restaurant.cuisine),
    },
  }
}

export async function viewCart(user: AuthedUser): Promise<{
  cart: CartSummary
  added?: MenuItem
}> {
  const { cart, items } = await getCartWithItems(user.id)
  const restaurantId =
    items.length > 0 ? items[0].dish.restaurantId : null
  const restaurantName =
    items.length > 0 ? items[0].dish.restaurant.name : null

  return {
    cart: {
      id: cart.id,
      restaurantId,
      restaurantName,
      itemCount: items.reduce((s, i) => s + i.quantity, 0),
      total: items.reduce((s, i) => s + i.quantity * i.unitPrice, 0),
      items: items.map((i) => ({
        id: i.id,
        dishId: i.dishId,
        dishName: i.dish.name,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
        lineTotal: i.quantity * i.unitPrice,
        allergens: parseAllergens(i.dish.allergens as string | null),
        vegType: i.dish.vegType,
        jainFriendly: i.dish.jainFriendly,
        spiceLevel: i.dish.spiceLevel,
        prepMinutes: i.dish.prepMinutes,
        restaurantId: i.dish.restaurantId,
        restaurantName: i.dish.restaurant.name,
        photoUrl: dishPhoto(
          { id: i.dishId, name: i.dish.name },
          i.dish.restaurant.cuisine,
        ),
      })),
    },
  }
}

export async function clearCart(user: AuthedUser): Promise<void> {
  const cart = await getOrCreateCart(user.id)
  await prisma.cartItem.deleteMany({ where: { cartId: cart.id } })
  await prisma.cart.update({
    where: { id: cart.id },
    data: {
      pendingConfirmationId: null,
      pendingConfirmationExpiresAt: null,
    },
  })
}

/* ------------------------------------------------------------------ */
/* preview_order                                                      */
/* ------------------------------------------------------------------ */

export interface OrderPreview {
  ok: boolean
  confirmationId?: string
  confirmationExpiresAt?: string
  reason?: string
  message: string
  total: number
  etaMinutes: number
  prepMinutes: number
  travelMinutes: number
  restaurant: { id: string; name: string; isOpen: boolean }
  items: CartSummary['items']
  budgetOver2000?: boolean
}

export async function previewOrder(
  user: AuthedUser,
  opts: { confirmHighBudget?: boolean } = {},
): Promise<OrderPreview> {
  const { cart, items } = await getCartWithItems(user.id)
  if (items.length === 0) {
    return {
      ok: false,
      reason: 'empty_cart',
      message: 'Your cart is empty. Add some items first.',
      total: 0,
      etaMinutes: 0,
      prepMinutes: 0,
      travelMinutes: 0,
      restaurant: { id: '', name: '', isOpen: false },
      items: [],
    }
  }

  const restaurantIds = distinctRestaurants(items as any)
  if (restaurantIds.length !== 1) {
    return {
      ok: false,
      reason: 'mixed_restaurant',
      message: 'Please order from one restaurant at a time.',
      total: 0,
      etaMinutes: 0,
      prepMinutes: 0,
      travelMinutes: 0,
      restaurant: { id: '', name: '', isOpen: false },
      items: [],
    }
  }

  const restaurantId = restaurantIds[0]
  const restaurant = await prisma.restaurant.findUnique({
    where: { id: restaurantId },
  })
  if (!restaurant) {
    throw new ServiceError('not_found', 'Restaurant not found', 404)
  }
  if (!restaurant.isOpen) {
    return {
      ok: false,
      reason: 'restaurant_closed',
      message: `"${restaurant.name}" is currently closed and cannot take orders.`,
      total: 0,
      etaMinutes: 0,
      prepMinutes: 0,
      travelMinutes: 0,
      restaurant: { id: restaurant.id, name: restaurant.name, isOpen: false },
      items: [],
    }
  }

  // Re-run guardrails on every cart item (defence in depth).
  for (const it of items) {
    const allowed = checkDishAllowed(
      { diet: user.diet, allergens: user.allergens },
      {
        id: it.dishId,
        name: it.dish.name,
        vegType: it.dish.vegType,
        jainFriendly: it.dish.jainFriendly,
        allergens: parseAllergens(it.dish.allergens as string | null),
        price: it.unitPrice,
      },
    )
    if (!allowed.allowed) throw new ServiceError(allowed.reason, allowed.message)
  }

  const prep = Math.max(...items.map((i) => i.dish.prepMinutes))
  const loc = userLocation(user)
  const travel = travelMinutes(restaurant.lat, restaurant.lng, loc.lat, loc.lng)
  const eta = etaMinutes(prep, travel)
  const total = items.reduce((s, i) => s + i.quantity * i.unitPrice, 0)

  // Guardrail M5: ask again above ₹2,000 unless explicitly confirmed.
  const budget = checkBudget(total, opts)
  if (!budget.ok) {
    return {
      ok: false,
      reason: 'budget_over_2000',
      message: budget.message ?? 'Order exceeds ₹2,000. Please confirm to proceed.',
      total,
      etaMinutes: eta,
      prepMinutes: prep,
      travelMinutes: travel,
      restaurant: { id: restaurant.id, name: restaurant.name, isOpen: true },
      items: items.map((i) => ({ ...i })),
      budgetOver2000: true,
    }
  }

  // Issue a short-lived confirmation id bound to this cart state.
  const { v4: uuidv4 } = await import('uuid')
  const confirmationId = uuidv4()
  const ttlMinutes = Number(process.env.CONFIRMATION_TTL_MINUTES ?? 10)
  const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000)

  await prisma.cart.update({
    where: { id: cart.id },
    data: {
      pendingConfirmationId: confirmationId,
      pendingConfirmationExpiresAt: expiresAt,
    },
  })

  return {
    ok: true,
    confirmationId,
    confirmationExpiresAt: expiresAt.toISOString(),
    message: `Preview ready. Total ₹${total}, estimated ${eta} minutes. Confirm to place the order.`,
    total,
    etaMinutes: eta,
    prepMinutes: prep,
    travelMinutes: travel,
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      isOpen: restaurant.isOpen,
    },
    items: items.map((i) => ({ ...i })),
  }
}

/* ------------------------------------------------------------------ */
/* place_order                                                        */
/* ------------------------------------------------------------------ */

export interface PlacedOrder {
  orderId: string
  status: string
  total: number
  etaMinutes: number
  confirmationId: string
  restaurant: { id: string; name: string }
}

export async function placeOrder(
  user: AuthedUser,
  confirmationId: string,
): Promise<PlacedOrder> {
  const cart = await prisma.cart.findFirst({
    where: { userId: user.id },
    include: { items: { include: { dish: { include: { restaurant: true } } } } },
  })
  if (!cart) {
    throw new ServiceError('not_found', 'No cart found', 404)
  }

  // Confirmation id must be valid, unexpired, and match this cart.
  if (
    !cart.pendingConfirmationId ||
    cart.pendingConfirmationId !== confirmationId ||
    !cart.pendingConfirmationExpiresAt ||
    cart.pendingConfirmationExpiresAt < new Date()
  ) {
    throw new ServiceError(
      'invalid_confirmation',
      'Invalid or expired confirmation id. Run preview_order first and confirm.',
      403,
    )
  }

  const items = cart.items
  if (items.length === 0) {
    throw new ServiceError('empty_cart', 'Cart is empty', 400)
  }

  const restaurantIds = distinctRestaurants(items as any)
  if (restaurantIds.length !== 1) {
    throw new ServiceError('mixed_restaurant', 'Mixed restaurants in cart', 400)
  }
  const restaurantId = restaurantIds[0]
  const restaurant = items[0].dish.restaurant
  if (!restaurant.isOpen) {
    throw new ServiceError(
      'restaurant_closed',
      `"${restaurant.name}" is now closed.`,
      400,
    )
  }

  // Re-validate guardrails before charging.
  for (const it of items) {
    const allowed = checkDishAllowed(
      { diet: user.diet, allergens: user.allergens },
      {
        id: it.dishId,
        name: it.dish.name,
        vegType: it.dish.vegType,
        jainFriendly: it.dish.jainFriendly,
        allergens: parseAllergens(it.dish.allergens as string | null),
        price: it.unitPrice,
      },
    )
    if (!allowed.allowed) throw new ServiceError(allowed.reason, allowed.message)
  }

  const total = items.reduce((s, i) => s + i.quantity * i.unitPrice, 0)
  const budget = checkBudget(total)
  if (!budget.ok) {
    throw new ServiceError(
      'budget_over_2000',
      budget.message ?? 'Order exceeds ₹2,000.',
      400,
    )
  }

  const prep = Math.max(...items.map((i) => i.dish.prepMinutes))
  const loc = userLocation(user)
  const travel = travelMinutes(
    restaurant.lat,
    restaurant.lng,
    loc.lat,
    loc.lng,
  )
  const eta = etaMinutes(prep, travel)

  const order = await prisma.order.create({
    data: {
      userId: user.id,
      restaurantId,
      status: 'PLACED',
      total,
      etaMinutes: eta,
      items: {
        create: items.map((i) => ({
          dishId: i.dishId,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
        })),
      },
    },
    include: { items: { include: { dish: true } } },
  })

  // Clear the cart and consume the confirmation id.
  await prisma.cart.update({
    where: { id: cart.id },
    data: {
      pendingConfirmationId: null,
      pendingConfirmationExpiresAt: null,
    },
  })
  await prisma.cartItem.deleteMany({ where: { cartId: cart.id } })

  return {
    orderId: order.id,
    status: order.status,
    total,
    etaMinutes: eta,
    confirmationId,
    restaurant: { id: restaurant.id, name: restaurant.name },
  }
}

/* ------------------------------------------------------------------ */
/* track_order / cancel_order                                         */
/* ------------------------------------------------------------------ */

export interface OrderView {
  orderId: string
  status: string
  total: number
  etaMinutes: number | null
  restaurant: { id: string; name: string; isOpen: boolean }
  items: {
    dishName: string
    quantity: number
    unitPrice: number
    lineTotal: number
  }[]
  createdAt: string
  updatedAt: string
  canCancel: boolean
  message: string
}

export async function trackOrder(
  user: AuthedUser,
  orderId: string,
): Promise<OrderView> {
  const order = await prisma.order.findFirst({
    where: { id: orderId, userId: user.id },
    include: { items: { include: { dish: true } }, restaurant: true },
  })
  if (!order) {
    throw new ServiceError('not_found', 'Order not found', 404)
  }

  const statusMessages: Record<string, string> = {
    PLACED: 'Your order has been placed.',
    ACCEPTED: 'The restaurant has accepted your order.',
    PREPARING: 'Your food is being prepared.',
    OUT_FOR_DELIVERY: "Your order is out for delivery.",
    DELIVERED: 'Your order has been delivered.',
    CANCELLED: 'Your order was cancelled.',
  }

  return {
    orderId: order.id,
    status: order.status,
    total: order.total,
    etaMinutes: order.etaMinutes,
    restaurant: {
      id: order.restaurant.id,
      name: order.restaurant.name,
      isOpen: order.restaurant.isOpen,
    },
    items: order.items.map((i) => ({
      dishName: i.dish.name,
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      lineTotal: i.quantity * i.unitPrice,
    })),
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    canCancel: order.status === 'PLACED' || order.status === 'ACCEPTED',
    message: statusMessages[order.status] ?? order.status,
  }
}

export async function cancelOrder(
  user: AuthedUser,
  orderId: string,
): Promise<{ orderId: string; status: string }> {
  const order = await prisma.order.findFirst({
    where: { id: orderId, userId: user.id },
  })
  if (!order) throw new ServiceError('not_found', 'Order not found', 404)
  if (order.status !== 'PLACED' && order.status !== 'ACCEPTED') {
    throw new ServiceError(
      'not_cancellable',
      `Cannot cancel an order in ${order.status} status.`,
      400,
    )
  }
  await prisma.order.update({
    where: { id: order.id },
    data: { status: 'CANCELLED' },
  })
  return { orderId: order.id, status: 'CANCELLED' }
}

/* ------------------------------------------------------------------ */
/* order history (preference memory G2)                               */
/* ------------------------------------------------------------------ */

export async function recentOrders(user: AuthedUser, limit = 10) {
  return prisma.order.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
    take: limit,
    include: { restaurant: true, items: { include: { dish: true } } },
  })
}
