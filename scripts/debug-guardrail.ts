import { loadEnv } from '../src/shared/env'
loadEnv()
import { prisma } from '../src/shared/db'
import { checkDishAllowed } from '../src/shared/guardrails'
import { parseAllergens } from '../src/shared/services'

async function main() {
  // Check how allergens are stored in DB
  const dish = await prisma.dish.findUnique({ where: { id: 'D0010' } })
  console.log('D0010 allergens raw:', JSON.stringify(dish.allergens), 'type:', typeof dish.allergens)
  console.log('D0010 parsed:', parseAllergens(dish.allergens as string | null))

  const dish2 = await prisma.dish.findUnique({ where: { id: 'D0002' } })
  console.log('D0002 vegType:', dish2.vegType, 'jainFriendly:', dish2.jainFriendly)

  // Create a test user with peanut allergy
  const user = await prisma.user.create({
    data: {
      email: `debug_${Date.now()}_${Math.random().toString(36).slice(2)}@twiggy.test`,
      passwordHash: 'x',
      city: 'Bengaluru',
      diet: 'veg',
      allergens: JSON.stringify(['peanut']),
      defaultBudget: 500,
    },
  })
  console.log('User allergens raw:', JSON.stringify(user.allergens), 'type:', typeof user.allergens)
  console.log('User parsed:', parseAllergens(user.allergens as string | null))

  // Test checkDishAllowed directly
  const result = checkDishAllowed(
    { diet: 'veg', allergens: ['peanut'] },
    {
      id: 'D0010',
      name: 'Lemon Rice (Regular)',
      vegType: 'veg',
      jainFriendly: true,
      allergens: parseAllergens(dish.allergens as string | null),
      price: 228,
    },
  )
  console.log('checkDishAllowed (peanut user + peanut dish):', result)

  const result2 = checkDishAllowed(
    { diet: 'veg', allergens: [] },
    {
      id: 'D0002',
      name: 'Chettinad Chicken',
      vegType: 'nonveg',
      jainFriendly: false,
      allergens: [],
      price: 286,
    },
  )
  console.log('checkDishAllowed (veg user + nonveg dish):', result2)

  await prisma.user.delete({ where: { id: user.id } })
  await prisma.$disconnect()
}

main().catch((e) => console.error(e))
