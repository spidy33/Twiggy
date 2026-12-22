/**
 * Seed the Twiggy database from the dataset (restaurants.json + dishes.json).
 *
 * Usage:
 *   DATABASE_URL="file:./dev.db" npx tsx scripts/seed.ts
 *
 * Idempotent: deletes existing data then re-inserts. Keeps original ids
 * (R001..R120, D0001..D3000) so automated tests can reference them
 * (e.g. get_menu on R001, add_to_cart D0001).
 */

import { loadEnv } from '../src/shared/env'
loadEnv()

import { PrismaClient } from '@prisma/client'
import * as fs from 'fs'
import * as path from 'path'

const prisma = new PrismaClient()

const SEED_DIR = path.resolve(process.cwd(), 'seed-data')

async function main() {
  const restaurantsPath = path.join(SEED_DIR, 'restaurants.json')
  const dishesPath = path.join(SEED_DIR, 'dishes.json')

  if (!fs.existsSync(restaurantsPath)) {
    throw new Error(`Missing ${restaurantsPath}`)
  }
  if (!fs.existsSync(dishesPath)) {
    throw new Error(`Missing ${dishesPath}`)
  }

  const restaurants: Array<{
    id: string
    name: string
    city: string
    cuisine: string
    description: string
    lat: number
    lng: number
    rating: number
    open_hours: string
    is_open: boolean
    price_band: number
  }> = JSON.parse(fs.readFileSync(restaurantsPath, 'utf8'))

  const dishes: Array<{
    id: string
    restaurant_id: string
    name: string
    veg_type: string
    jain_friendly: boolean
    spice_level: number
    allergens: string[]
    price: number
    prep_minutes: number
    rating: number
  }> = JSON.parse(fs.readFileSync(dishesPath, 'utf8'))

  console.log(
    `Seeding ${restaurants.length} restaurants and ${dishes.length} dishes…`,
  )

  await prisma.orderItem.deleteMany()
  await prisma.order.deleteMany()
  await prisma.cartItem.deleteMany()
  await prisma.cart.deleteMany()
  await prisma.dish.deleteMany()
  await prisma.restaurant.deleteMany()

  for (const r of restaurants) {
    await prisma.restaurant.create({
      data: {
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        description: r.description,
        lat: r.lat,
        lng: r.lng,
        rating: r.rating,
        openHours: r.open_hours,
        isOpen: r.is_open,
        priceBand: r.price_band,
      },
    })
  }

  for (const d of dishes) {
    await prisma.dish.create({
      data: {
        id: d.id,
        restaurantId: d.restaurant_id,
        name: d.name,
        vegType: d.veg_type,
        jainFriendly: d.jain_friendly,
        spiceLevel: d.spice_level,
        allergens: JSON.stringify(d.allergens ?? []),
        price: d.price,
        prepMinutes: d.prep_minutes,
        rating: d.rating,
      },
    })
  }

  console.log('Seed complete.')
  await prisma.$disconnect()
}

main().catch((err) => {
  console.error('Seed failed:', err)
  process.exit(1)
})
