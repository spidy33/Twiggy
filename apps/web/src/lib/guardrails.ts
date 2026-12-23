/**
 * Client-side (Next.js agent) mirror of the code-enforced guardrails in
 * src/shared/guardrails.ts. The backend REST/MCP service layer enforces the
 * same rules on every write, so this layer only filters recommendations.
 */

export type Diet = 'veg' | 'non-veg' | 'jain' | 'eggetarian' | string

export interface UserProfile {
  city: string
  diet: Diet
  allergens: string[]
  defaultBudget: number | null
  address: string | null
  addressLat: number | null
  addressLng: number | null
}

export interface DishLike {
  id: string
  name: string
  vegType: string
  jainFriendly: boolean
  allergens: string[]
  price: number
  prepMinutes?: number
}

export function checkDishAllowed(
  user: { diet: Diet; allergens: string[] },
  dish: DishLike,
): { allowed: true } | { allowed: false; reason: string; message: string } {
  const diet = String(user.diet ?? 'veg').toLowerCase()
  const userAllergens = new Set((user.allergens ?? []).map((a) => a.toLowerCase().trim()))
  const conflict = (dish.allergens ?? []).filter((a) => userAllergens.has(a.toLowerCase().trim()))
  if (conflict.length > 0) {
    return {
      allowed: false,
      reason: 'allergen',
      message: `"${dish.name}" contains ${conflict.join(', ')} (your allergen).`,
    }
  }
  const vegType = String(dish.vegType ?? '').toLowerCase()
  if (diet === 'veg' && vegType !== 'veg') {
    return { allowed: false, reason: 'diet', message: `"${dish.name}" is not vegetarian.` }
  }
  if (diet === 'jain' && (!dish.jainFriendly || vegType !== 'veg')) {
    return { allowed: false, reason: 'diet', message: `"${dish.name}" is not Jain-friendly.` }
  }
  if (diet === 'eggetarian' && vegType === 'nonveg') {
    return { allowed: false, reason: 'diet', message: `"${dish.name}" is non-vegetarian.` }
  }
  return { allowed: true }
}

export function isFastFoodCuisine(cuisine: string): boolean {
  return /street food|south indian|chinese|north indian|healthy/i.test(cuisine ?? '')
}

export function locationLabel(user: UserProfile): string {
  const city = user.city || 'Bengaluru'
  const address = (user.address ?? '').trim()
  if (address) {
    return address.toLowerCase().includes(city.toLowerCase())
      ? address
      : `${address}, ${city}`
  }
  return `${city} (city centre)`
}
