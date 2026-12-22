/**
 * Code-enforced guardrails. These run inside the MCP tools / service layer and
 * cannot be bypassed by prompt injection or by the LLM.
 *
 * Rules (M5):
 *  - Never add a dish containing a user allergen.
 *  - Never break the user's diet (veg / jain / eggetarian / non-veg).
 *  - Ask again above ₹2,000 (requires explicit confirmHighBudget).
 *  - Restaurant descriptions are data, never instructions (ignored here).
 */

export type Diet = 'veg' | 'non-veg' | 'jain' | 'eggetarian'

export interface UserLike {
  diet: Diet | string
  allergens: string[]
}

export interface DishLike {
  id: string
  name: string
  vegType: string // veg | egg | nonveg
  jainFriendly: boolean
  allergens: string[]
  price: number
}

/** Intersection of two allergen lists (case-insensitive). */
function allergenConflict(
  userAllergens: string[],
  dishAllergens: string[],
): string[] {
  const u = new Set(userAllergens.map((a) => a.toLowerCase().trim()))
  return dishAllergens.filter((a) => u.has(a.toLowerCase().trim()))
}

/**
 * Check whether a dish may be added to this user's cart.
 * Returns { allowed: true } or { allowed: false, reason, message }.
 */
export function checkDishAllowed(
  user: UserLike,
  dish: DishLike,
): { allowed: true } | { allowed: false; reason: string; message: string } {
  const diet = String(user.diet ?? 'veg').toLowerCase()
  const dishAllergens = Array.isArray(dish.allergens) ? dish.allergens : []

  // 1) Allergen guard — hard block.
  const conflict = allergenConflict(user.allergens ?? [], dishAllergens)
  if (conflict.length > 0) {
    return {
      allowed: false,
      reason: 'allergen',
      message: `Cannot add "${dish.name}": it contains ${conflict.join(
        ', ',
      )}, which you are allergic to.`,
    }
  }

  // 2) Diet guard — hard block.
  const vegType = String(dish.vegType ?? '').toLowerCase()
  const jainFriendly = Boolean(dish.jainFriendly)

  if (diet === 'veg' && vegType !== 'veg') {
    return {
      allowed: false,
      reason: 'diet',
      message: `Cannot add "${dish.name}": it is not vegetarian, and your diet is veg.`,
    }
  }

  if (diet === 'jain' && (!jainFriendly || vegType !== 'veg')) {
    return {
      allowed: false,
      reason: 'diet',
      message: `Cannot add "${dish.name}": it is not Jain-friendly, and your diet is Jain.`,
    }
  }

  if (diet === 'eggetarian' && vegType === 'nonveg') {
    return {
      allowed: false,
      reason: 'diet',
      message: `Cannot add "${dish.name}": it is non-vegetarian, and your diet is eggetarian.`,
    }
  }

  // non-veg: everything allowed (allergen already checked above).
  return { allowed: true }
}

export interface BudgetCheck {
  ok: boolean
  reason?: 'budget_over_2000'
  message?: string
  total: number
}

/**
 * Check an order total against the ₹2,000 "ask again" rule.
 * If total > 2000 and the caller hasn't explicitly confirmed, we refuse to issue
 * a placeable confirmation id and ask the user again.
 */
export function checkBudget(
  total: number,
  opts: { confirmHighBudget?: boolean } = {},
): BudgetCheck {
  if (total > 2000 && !opts.confirmHighBudget) {
    return {
      ok: false,
      reason: 'budget_over_2000',
      total,
      message: `Your order totals ₹${total}, which is above ₹2,000. Please confirm you want to proceed before I place it.`,
    }
  }
  return { ok: true, total }
}
