/**
 * Delivery ETA helpers.
 * ETA = dish prep_minutes + travel time from restaurant to the user's address.
 * Travel time is estimated from haversine distance at ~20 km/h city traffic
 * (≈ 3 minutes per km).
 */

const CITY_CENTRES: Record<string, { lat: number; lng: number }> = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  pune: { lat: 18.5204, lng: 73.8567 },
}

export function cityCentre(city: string): { lat: number; lng: number } {
  return CITY_CENTRES[city.toLowerCase()] ?? CITY_CENTRES.bengaluru
}

function toRad(x: number): number {
  return (x * Math.PI) / 180
}

/**
 * Haversine distance in km between two lat/lng points.
 */
export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const R = 6371 // km
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  return R * c
}

/**
 * User location: uses addressLat/addressLng if set, otherwise falls back to the
 * city centre of the user's city.
 */
export function userLocation(user: {
  city?: string
  addressLat?: number | null
  addressLng?: number | null
}): { lat: number; lng: number } {
  if (
    typeof user.addressLat === 'number' &&
    typeof user.addressLng === 'number'
  ) {
    return { lat: user.addressLat, lng: user.addressLng }
  }
  return cityCentre(user.city ?? 'Bengaluru')
}

/**
 * Travel minutes from restaurant to user (≈ 3 min/km in city traffic), minimum 3 min.
 */
export function travelMinutes(
  restaurantLat: number,
  restaurantLng: number,
  userLat: number,
  userLng: number,
): number {
  const km = haversineKm(restaurantLat, restaurantLng, userLat, userLng)
  return Math.max(3, Math.ceil(km * 3))
}

/**
 * ETA in minutes = prep_minutes + travel time.
 */
export function etaMinutes(prepMinutes: number, travelMin: number): number {
  return prepMinutes + travelMin
}
