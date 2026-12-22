/**
 * Order status simulator (local dev only).
 *
 * Drives the order lifecycle PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
 * in the background. On Vercel/serverless, order status is computed on-read instead
 * (see src/shared/services.ts trackOrder) because background processes don't run.
 */

import { prisma } from './db'

const TICK_MS = Number(process.env.ORDER_SIMULATOR_TICK_MS ?? 3000)

const STAGES: string[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
]

let running = false
let timer: NodeJS.Timeout | null = null

export function startSimulator(): void {
  if (running) return
  running = true
  // eslint-disable-next-line no-console
  console.log(`[simulator] order status simulator started (tick ${TICK_MS}ms)`)
  tick()
  timer = setInterval(tick, TICK_MS)
}

export function stopSimulator(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  running = false
}

async function tick(): Promise<void> {
  try {
    const now = new Date()
    const due = await prisma.order.findMany({
      where: {
        status: { in: ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY'] },
      },
    })
    for (const order of due) {
      const currentIdx = STAGES.indexOf(order.status)
      if (currentIdx === -1 || currentIdx >= STAGES.length - 1) continue
      const updatedAt = new Date(order.updatedAt)
      if (now.getTime() - updatedAt.getTime() >= TICK_MS) {
        const next = STAGES[currentIdx + 1]
        await prisma.order.update({
          where: { id: order.id },
          data: { status: next },
        })
        // eslint-disable-next-line no-console
        console.log(`[simulator] order ${order.id}: ${order.status} → ${next}`)
      }
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[simulator] tick error:', err)
  }
}
