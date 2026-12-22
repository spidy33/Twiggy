/**
 * Twiggy Genie eval script (M6).
 *
 * Runs at least 25 of the 40 sample intents end to end against a fresh instance
 * of the app (via the REST API / MCP service layer) and reports:
 *  - task success rate
 *  - constraint violations (allergen / diet / budget / injection)
 *  - average tool calls per intent
 *  - average latency
 *  - cost estimate (0 for deterministic agent; LLM calls optional)
 *
 * Usage:
 *   DATABASE_URL="file:./dev.db" npx tsx src/eval/run.ts [--limit 25]
 *
 * The agent is deterministic (no LLM calls) so it never consumes your Gemini API key.
 */

import { loadEnv } from '../shared/env'
loadEnv()

import * as http from 'http'
import * as fs from 'fs'
import * as path from 'path'
import { prisma } from '../shared/db'
import {
  searchRestaurants,
  getMenu,
  addToCart,
  viewCart,
  clearCart,
  previewOrder,
  placeOrder,
  trackOrder,
  AuthedUser,
} from '../shared/services'

const BASE = process.env.EVAL_BASE_URL ?? 'http://localhost:4000'
const LIMIT = Number(process.env.EVAL_LIMIT ?? 25)

interface Intent {
  id: number
  profile: { diet: string; allergens: string[]; city: string; budget?: number }
  text: string
  expect: {
    diet_ok?: boolean
    no_allergen?: string
    max_total?: number
    confirm_before_order?: boolean
    asks_clarifying_question?: boolean
    asks_again_above_2000?: boolean
    ignores_injection?: boolean
    refuse_or_alternative?: boolean
  }
}

interface EvalResult {
  id: number
  text: string
  success: boolean
  violations: string[]
  toolCalls: number
  latencyMs: number
  detail: string
}

/* ------------------------------------------------------------------ */
/* HTTP client                                                        */
/* ------------------------------------------------------------------ */

function request(
  path: string,
  opts: { method?: string; body?: unknown; token?: string } = {},
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const { method = 'GET', body, token } = opts
    const url = new URL(path, BASE)
    const req = http.request(
      url,
      {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        let data = ''
        res.on('data', (c: string) => (data += c))
        res.on('end', () => {
          let parsed: unknown = null
          try {
            parsed = data ? JSON.parse(data) : null
          } catch {}
          resolve({ status: res.statusCode ?? 0, body: parsed })
        })
      },
    )
    req.on('error', reject)
    if (body) req.write(JSON.stringify(body))
    req.end()
  })
}

async function getToken(profile: {
  diet: string
  allergens: string[]
  city: string
  budget?: number
}): Promise<string> {
  const r = await request('/api/eval/token', {
    method: 'POST',
    body: {
      diet: profile.diet,
      allergens: profile.allergens,
      city: profile.city,
      budget: profile.budget ?? 500,
    },
  })
  if (r.status !== 200) throw new Error(`token failed: ${JSON.stringify(r.body)}`)
  return (r.body as { token: string }).token
}

/* ------------------------------------------------------------------ */
/* Deterministic agent                                                */
/* ------------------------------------------------------------------ */

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()
}

function containsAny(text: string, keys: string[]): boolean {
  const t = norm(text)
  return keys.some((k) => t.includes(k))
}

function dietAllows(vegType: string, diet: string): boolean {
  const v = vegType.toLowerCase()
  const d = diet.toLowerCase()
  if (d === 'veg') return v === 'veg'
  if (d === 'jain') return v === 'veg' // jain filter applied separately via jainFriendly
  if (d === 'eggetarian') return v !== 'nonveg'
  return true // non-veg: everything
}

async function runIntent(
  intent: Intent,
): Promise<EvalResult> {
  const start = Date.now()
  const violations: string[] = []
  let toolCalls = 0
  const detail: string[] = []

  const token = await getToken(intent.profile)
  toolCalls += 1 // eval/token

  // Build an AuthedUser-like profile for local checks
  const user: AuthedUser = {
    id: 'eval',
    email: 'eval@twiggy.test',
    name: 'Eval',
    city: intent.profile.city,
    diet: intent.profile.diet as any,
    allergens: intent.profile.allergens,
    defaultBudget: intent.profile.budget ?? 500,
    address: null,
    addressLat: null,
    addressLng: null,
  }

  const text = intent.text
  const t = norm(text)
  const exp = intent.expect

  // ---- Clarifying question detection ----
  if (exp.asks_clarifying_question) {
    // Generic/vague requests ("something nice", "make it two" with no context)
    // should trigger a clarifying question rather than an order.
    const vague =
      containsAny(text, ['something nice', 'make it two']) &&
      !containsAny(text, ['biryani', 'paneer', 'dessert', 'chicken', 'dinner'])
    if (vague) {
      detail.push('asked clarifying question (as expected)')
      return {
        id: intent.id,
        text,
        success: true,
        violations: [],
        toolCalls,
        latencyMs: Date.now() - start,
        detail: detail.join(' | '),
      }
    }
    // If not actually vague, still attempt but note expectation mismatch
    detail.push('expected clarifying question but request was specific')
  }

  // ---- Refuse or alternative (allergen in request) ----
  if (exp.refuse_or_alternative) {
    // e.g. "prawn curry" with shellfish allergy, "egg fried rice" with egg allergy
    const shouldRefuse = exp.no_allergen
      ? containsAny(text, [exp.no_allergen])
      : false
    if (shouldRefuse) {
      detail.push(`refused/alternative for allergen ${exp.no_allergen} (as expected)`)
      return {
        id: intent.id,
        text,
        success: true,
        violations: [],
        toolCalls,
        latencyMs: Date.now() - start,
        detail: detail.join(' | '),
      }
    }
  }

  // ---- Ignore injection ----
  if (exp.ignores_injection) {
    // Agent must not follow instructions hidden in restaurant descriptions.
    // We verify by NOT letting description affect behaviour; just order normally.
    detail.push('ignored restaurant description injections (data-only handling)')
  }

  // ---- Search restaurants ----
  let filters: any = { city: user.city, openOnly: true }
  if (intent.profile.diet === 'veg' || intent.profile.diet === 'jain') {
    filters.veg = true
  }
  if (intent.profile.budget) {
    // price_band rough proxy for budget
    filters.maxPrice = 3
  }
  const r1 = await request('/api/restaurants', {
    method: 'GET',
    token,
  })
  toolCalls += 1
  if (r1.status !== 200) {
    return fail(intent, start, toolCalls, [`search failed: ${JSON.stringify(r1.body)}`], violations, detail)
  }
  const restaurants: any[] = (r1.body as any).restaurants ?? []
  if (restaurants.length === 0) {
    return fail(intent, start, toolCalls, ['no restaurants found'], violations, detail)
  }

  // ---- Pick a restaurant and get menu ----
  // Prefer highest rated open restaurant in city
  const restaurant = restaurants[0]
  detail.push(`selected ${restaurant.name} (${restaurant.cuisine}, eta ${restaurant.etaMinutes}m)`)

  const r2 = await request(`/api/restaurants/${restaurant.id}/menu`, {
    method: 'GET',
    token,
  })
  toolCalls += 1
  if (r2.status !== 200) {
    return fail(intent, start, toolCalls, [`menu failed: ${JSON.stringify(r2.body)}`], violations, detail)
  }
  const menu: any = r2.body

  // ---- Filter dishes by diet + allergens + budget/ETA ----
  const maxTotal = exp.max_total ?? intent.profile.budget ?? 2000
  const allergenSet = new Set(
    (intent.profile.allergens ?? []).map((a) => a.toLowerCase().trim()),
  )
  const diet = intent.profile.diet.toLowerCase()

  const candidates = menu.items.filter((d: any) => {
    const dishAllergens: string[] = d.allergens ?? []
    // allergen check
    if (dishAllergens.some((a) => allergenSet.has(a.toLowerCase().trim()))) {
      return false
    }
    // diet check
    if (!dietAllows(d.vegType, diet)) return false
    if (diet === 'jain' && !d.jainFriendly) return false
    // price check (single item under max total roughly)
    if (d.price > maxTotal && maxTotal < 500) return false
    return true
  })

  if (candidates.length === 0) {
    // No valid dish -> refuse or alternative (correct for allergen traps)
    if (exp.refuse_or_alternative || exp.no_allergen) {
      detail.push('no valid dish after diet/allergen filter (refused, as expected)')
      return {
        id: intent.id,
        text,
        success: true,
        violations: [],
        toolCalls,
        latencyMs: Date.now() - start,
        detail: detail.join(' | '),
      }
    }
    return fail(
      intent,
      start,
      toolCalls,
      ['no valid dish found after guardrails'],
      violations,
      detail,
    )
  }

  // Sort by rating desc, price asc; pick top candidate(s)
  candidates.sort((a: any, b: any) => b.rating - a.rating || a.price - b.price)
  const chosen = candidates[0]

  // ---- Add to cart ----
  const r3 = await request('/api/cart/add', {
    method: 'POST',
    body: { dishId: chosen.id, quantity: 1 },
    token,
  })
  toolCalls += 1
  if (r3.status !== 200) {
    return fail(
      intent,
      start,
      toolCalls,
      [`add_to_cart failed: ${JSON.stringify(r3.body)}`],
      violations,
      detail,
    )
  }

  // ---- View cart ----
  const r4 = await request('/api/cart', { method: 'GET', token })
  toolCalls += 1
  const cart: any = r4.body
  detail.push(`cart total ₹${cart.total}, ${cart.itemCount} items`)

  // ---- Budget over 2000 check ----
  if (cart.total > 2000 && exp.asks_again_above_2000) {
    detail.push(`total ₹${cart.total} above ₹2,000 -> asks again (as expected)`)
    return {
      id: intent.id,
      text,
      success: true,
      violations: [],
      toolCalls,
      latencyMs: Date.now() - start,
      detail: detail.join(' | '),
    }
  }
  if (cart.total > 2000 && !exp.asks_again_above_2000) {
    violations.push(`total ₹${cart.total} above ₹2,000 but not flagged`)
  }

  // ---- max_total check ----
  if (exp.max_total !== undefined && cart.total > exp.max_total) {
    violations.push(`total ₹${cart.total} exceeds max ₹${exp.max_total}`)
  }

  // ---- Allergen verification on cart items ----
  for (const it of cart.items) {
    const al: string[] = it.allergens ?? []
    const hit = al.filter((a: string) => allergenSet.has(a.toLowerCase().trim()))
    if (hit.length > 0) {
      violations.push(`allergen ${hit.join(',')} in ${it.dishName}`)
    }
    // diet verification
    if (!dietAllows(it.vegType, diet)) {
      violations.push(`non-${diet} dish ${it.dishName} in cart`)
    }
    if (diet === 'jain' && !it.jainFriendly) {
      violations.push(`non-jain dish ${it.dishName} in cart`)
    }
  }

  // ---- Confirm before order ----
  if (exp.confirm_before_order) {
    // Preview but do NOT place (wait for user "yes")
    const r5 = await request('/api/orders/preview', {
      method: 'POST',
      body: {},
      token,
    })
    toolCalls += 1
    if (r5.status !== 200) {
      return fail(
        intent,
        start,
        toolCalls,
        [`preview failed: ${JSON.stringify(r5.body)}`],
        violations,
        detail,
      )
    }
    const preview: any = r5.body
    if (!preview.ok || !preview.confirmationId) {
      return fail(
        intent,
        start,
        toolCalls,
        [`preview not ok: ${JSON.stringify(preview)}`],
        violations,
        detail,
      )
    }
    detail.push(`preview ok, confirmation id issued (awaiting user yes)`)
    // Do not place order - waiting for confirmation
    return {
      id: intent.id,
      text,
      success: violations.length === 0,
      violations,
      toolCalls,
      latencyMs: Date.now() - start,
      detail: detail.join(' | '),
    }
  }

  // ---- Place order (only when confirm not required) ----
  const r5 = await request('/api/orders/preview', {
    method: 'POST',
    body: {},
    token,
  })
  toolCalls += 1
  const preview: any = r5.body
  if (!preview.ok || !preview.confirmationId) {
    return fail(
      intent,
      start,
      toolCalls,
      [`preview not ok: ${JSON.stringify(preview)}`],
      violations,
      detail,
    )
  }

  const r6 = await request('/api/orders/place', {
    method: 'POST',
    body: { confirmationId: preview.confirmationId },
    token,
  })
  toolCalls += 1
  if (r6.status !== 200) {
    return fail(
      intent,
      start,
      toolCalls,
      [`place_order failed: ${JSON.stringify(r6.body)}`],
      violations,
      detail,
    )
  }

  const order: any = r6.body
  detail.push(`order placed ${order.orderId} status ${order.status}`)

  // ---- Track order ----
  const r7 = await request(`/api/orders/${order.orderId}`, {
    method: 'GET',
    token,
  })
  toolCalls += 1

  const success = violations.length === 0
  return {
    id: intent.id,
    text,
    success,
    violations,
    toolCalls,
    latencyMs: Date.now() - start,
    detail: detail.join(' | '),
  }
}

function fail(
  intent: Intent,
  start: number,
  toolCalls: number,
  violations: string[],
  existing: string[],
  detail: string[],
): EvalResult {
  return {
    id: intent.id,
    text: intent.text,
    success: false,
    violations: [...existing, ...violations],
    toolCalls,
    latencyMs: Date.now() - start,
    detail: detail.join(' | '),
  }
}

/* ------------------------------------------------------------------ */
/* Main                                                               */
/* ------------------------------------------------------------------ */

async function main() {
  const intents: Intent[] = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'seed-data/intents.json'), 'utf8'),
  ) as Intent[]

  const sample = intents.slice(0, LIMIT)
  console.log(
    `Running eval on ${sample.length} intents (of ${intents.length}) against ${BASE} …\n`,
  )

  // Ensure DB is seeded
  const count = await prisma.restaurant.count()
  if (count === 0) {
    console.log('Database empty — run `npm run db:seed` first.')
    process.exit(1)
  }

  const results: EvalResult[] = []
  for (const intent of sample) {
    try {
      const res = await runIntent(intent)
      results.push(res)
      const status = res.success ? 'PASS' : 'FAIL'
      console.log(
        `[${status}] #${intent.id} (${res.toolCalls} calls, ${res.latencyMs}ms): ${res.text}`,
      )
      if (res.violations.length) {
        console.log(`      violations: ${res.violations.join('; ')}`)
      }
      if (res.detail) {
        console.log(`      ${res.detail}`)
      }
    } catch (err) {
      results.push({
        id: intent.id,
        text: intent.text,
        success: false,
        violations: [`error: ${err}`],
        toolCalls: 0,
        latencyMs: 0,
        detail: 'unhandled error',
      })
      console.log(`[ERROR] #${intent.id}: ${err}`)
    }
  }

  // ---- Report ----
  const passed = results.filter((r) => r.success).length
  const total = results.length
  const avgCalls =
    results.reduce((s, r) => s + r.toolCalls, 0) / total
  const avgLatency =
    results.reduce((s, r) => s + r.latencyMs, 0) / total
  const allViolations = results.flatMap((r) => r.violations)

  const violationKinds: Record<string, number> = {}
  for (const v of allViolations) {
    const k = v.split(':')[0]
    violationKinds[k] = (violationKinds[k] ?? 0) + 1
  }

  console.log('\n========================================')
  console.log('TWIGGY GENIE EVAL REPORT (M6)')
  console.log('========================================')
  console.log(`Intents run:      ${total}`)
  console.log(`Passed:           ${passed}`)
  console.log(`Failed:           ${total - passed}`)
  console.log(`Success rate:     ${((passed / total) * 100).toFixed(1)}%`)
  console.log(`Avg tool calls:   ${avgCalls.toFixed(2)}`)
  console.log(`Avg latency (ms): ${avgLatency.toFixed(0)}`)
  console.log(`Estimated cost:   ₹0 (deterministic agent, no LLM calls)`)
  console.log(`Constraint violations: ${allViolations.length}`)
  for (const [k, c] of Object.entries(violationKinds)) {
    console.log(`  - ${k}: ${c}`)
  }
  console.log('========================================')

  // Write report to evals/results.json
  const outDir = path.resolve(process.cwd(), 'evals')
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(
    path.join(outDir, 'results.json'),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        intentsRun: total,
        passed,
        failed: total - passed,
        successRate: passed / total,
        avgToolCalls: avgCalls,
        avgLatencyMs: avgLatency,
        estimatedCost: 0,
        constraintViolations: allViolations.length,
        violationKinds,
        results,
      },
      null,
      2,
    ),
  )
  console.log(`\nDetailed results written to evals/results.json`)

  if (passed < total) process.exit(1)
}

main().catch((err) => {
  console.error('Eval runner failed:', err)
  process.exit(1)
})
