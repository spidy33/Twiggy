/**
 * Curated photo URLs for restaurants and dishes.
 *
 * The supplied dataset has no image columns, so we attach verified, free-to-use
 * photography (Unsplash CDN + Wikimedia Commons) deterministically based on
 * cuisine / dish keywords and entity id. Photos are metadata only — never used
 * as instructions for the LLM.
 */

const UNSPLASH = (id: string, w = 640) =>
  `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=${w}&q=80`

/** Verified restaurant interiors / dining scenes. */
const RESTAURANT_PHOTOS = [
  UNSPLASH('1517248135467-4c7edcad34c4', 800),
  UNSPLASH('1552566626-52f8b828add9', 800),
  UNSPLASH('1555396273-367ea4eb4db5', 800),
  UNSPLASH('1550966871-3ed3cdb5ed0c', 800),
  UNSPLASH('1528605248644-14dd04022da1', 800),
  UNSPLASH('1544148103-0773bf10d330', 800),
  UNSPLASH('1473093295043-cdd812d0e601', 800),
  UNSPLASH('1414235077428-338989a2e8c0', 800),
  UNSPLASH('1556909114-f6e7ad7d3136', 800),
]

const R = (i: number): string => RESTAURANT_PHOTOS[i]!

/** Cuisine-preferred restaurant photos (hash picks one from the pool). */
const CUISINE_RESTAURANT_PHOTOS: Record<string, string[]> = {
  'South Indian': [R(0), R(3), R(6)],
  'Street Food': [R(4), R(1), R(5)],
  'Chinese': [R(2), R(7), R(0)],
  'Biryani': [R(7), R(1), R(8)],
  'North Indian': [R(7), R(0), R(2)],
  'Desserts': [R(5), R(4), R(1)],
  'Healthy': [R(6), R(8), R(3)],
  'Seafood': [R(8), R(2), R(7)],
}

function hash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return Math.abs(h)
}

export function restaurantPhoto(restaurant: {
  id: string
  cuisine?: string
}): string {
  const pool =
    CUISINE_RESTAURANT_PHOTOS[restaurant.cuisine ?? ''] ?? RESTAURANT_PHOTOS
  return pool[hash(restaurant.id) % pool.length]!
}

/** Verified dish photos, keyed by dish-name keywords. */
const DISH_PHOTOS: Array<{ keys: RegExp[]; urls: string[] }> = [
  {
    keys: [/dosa/i, /mysore/i],
    urls: [
      'https://upload.wikimedia.org/wikipedia/commons/4/43/Masala_dosa_01.jpg',
      UNSPLASH('1630383249896-424e482df921'),
    ],
  },
  { keys: [/idli/i], urls: [UNSPLASH('1608039829572-78524f79c4c7'), UNSPLASH('1630383249896-424e482df921')] },
  { keys: [/vada\b/i], urls: [UNSPLASH('1630383249896-424e482df921'), UNSPLASH('1601050690597-df0568f70950')] },
  { keys: [/upma/i], urls: [UNSPLASH('1601050690597-df0568f70950'), UNSPLASH('1546069901-ba9599a7e63c')] },
  { keys: [/biryani/i], urls: [UNSPLASH('1589302168068-964664d93dc0'), UNSPLASH('1603894584373-5ac82b2ae398')] },
  { keys: [/paneer|tikka/i], urls: [UNSPLASH('1567188040759-fb8a883dc6d8'), UNSPLASH('1585937421612-70a008356fbe')] },
  { keys: [/butter chicken|rogan|chicken|mutton/i], urls: [UNSPLASH('1603894584373-5ac82b2ae398'), UNSPLASH('1626082927389-6cd097cdc6ec')] },
  { keys: [/pani puri/i], urls: ['https://upload.wikimedia.org/wikipedia/commons/5/5c/Crispy_Pani_Puri.jpg', UNSPLASH('1601050690597-df0568f70950')] },
  { keys: [/bhel|dabeli|chaat/i], urls: ['https://upload.wikimedia.org/wikipedia/commons/b/be/BHEL_PURI_HOMEMADE_KOTA_032.jpg', UNSPLASH('1601050690597-df0568f70950')] },
  { keys: [/pav bhaji|vada pav/i], urls: [UNSPLASH('1568901346375-23c9450c58cd'), UNSPLASH('1567188040759-fb8a883dc6d8')] },
  { keys: [/paratha|chole/i], urls: ['https://upload.wikimedia.org/wikipedia/commons/f/fc/Aloo_Paratha_North_Indian.jpg', UNSPLASH('1567188040759-fb8a883dc6d8')] },
  { keys: [/dal makhani|khichdi|jeera rice|lemon rice/i], urls: [UNSPLASH('1585937421612-70a008356fbe'), UNSPLASH('1601050690597-df0568f70950')] },
  { keys: [/noodles|manchurian|hakka|schezwan/i], urls: [UNSPLASH('1607330289024-1535c6b4e1c1'), UNSPLASH('1589302168068-964664d93dc0')] },
  { keys: [/salad|quinoa|sprouts/i], urls: [UNSPLASH('1546069901-ba9599a7e63c'), UNSPLASH('1512621776951-a57141f2eefd')] },
  { keys: [/fish|prawn|crab/i], urls: [UNSPLASH('1574071318508-1cdbab80d002'), UNSPLASH('1555939594-58d7cb561ad1')] },
  { keys: [/brownie|chocolate/i], urls: [UNSPLASH('1606313564200-e75d5e30476c'), UNSPLASH('1578985545062-69928b1d9587')] },
  { keys: [/gulab|rasmalai|custard|chikki|dessert|sweet/i], urls: [UNSPLASH('1551024506-0bccd828d307'), UNSPLASH('1488477181946-6428a0291777'), UNSPLASH('1563805042-7684c019e1cb')] },
  { keys: [/egg/i], urls: [UNSPLASH('1604908176997-125f25cc6f3d'), UNSPLASH('1589302168068-964664d93dc0')] },
  { keys: [/thali/i], urls: [UNSPLASH('1585937421612-70a008356fbe'), UNSPLASH('1567188040759-fb8a883dc6d8')] },
]

const CUISINE_DISH_PHOTOS: Record<string, string> = {
  'South Indian': UNSPLASH('1630383249896-424e482df921'),
  'Street Food': UNSPLASH('1601050690597-df0568f70950'),
  'Chinese': UNSPLASH('1607330289024-1535c6b4e1c1'),
  'Biryani': UNSPLASH('1589302168068-964664d93dc0'),
  'North Indian': UNSPLASH('1585937421612-70a008356fbe'),
  'Desserts': UNSPLASH('1551024506-0bccd828d307'),
  'Healthy': UNSPLASH('1546069901-ba9599a7e63c'),
  'Seafood': UNSPLASH('1574071318508-1cdbab80d002'),
}

/** Fallback photo used by the UI if a remote photo fails to load. */
export const FALLBACK_FOOD_PHOTO = UNSPLASH('1546069901-ba9599a7e63c')
export const FALLBACK_RESTAURANT_PHOTO = R(0)

export function dishPhoto(dish: {
  id: string
  name: string
}, cuisine?: string): string {
  for (const group of DISH_PHOTOS) {
    if (group.keys.some((k) => k.test(dish.name))) {
      return group.urls[hash(dish.id) % group.urls.length]!
    }
  }
  return CUISINE_DISH_PHOTOS[cuisine ?? ''] ?? UNSPLASH('1585937421612-70a008356fbe')
}
