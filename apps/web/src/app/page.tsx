'use client'

import { useState, useEffect, useRef } from 'react'

type DishOption = {
  id: string
  name: string
  price: number
  prepMinutes: number
  etaMinutes: number
  vegType: string
  jainFriendly: boolean
  spiceLevel: number
  allergens: string[]
  rating: number
  photoUrl: string
  fastFood: boolean
}

type RestaurantOption = {
  id: string
  name: string
  cuisine: string
  rating: number
  isOpen: boolean
  distanceKm: number
  travelMinutes: number
  etaMinutes: number
  photoUrl: string
  fastFood: boolean
  dishes: DishOption[]
}

type ChatMessage = {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  toolCalls?: Array<{ name: string; args: string; ms: number }>
  options?: RestaurantOption[]
  location?: string
  model?: string
  llm?: boolean
  filters?: Record<string, unknown>
}

const FALLBACK_RESTAURANT_PHOTO =
  'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?auto=format&fit=crop&w=800&q=80'
const FALLBACK_FOOD_PHOTO =
  'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=640&q=80'

const profiles = [
  {
    location: '100 Feet Road, Indiranagar, Bengaluru',
    city: 'Bengaluru',
    lat: 12.9784,
    lng: 77.6408,
    dietCode: 'veg' as const,
    diet: 'Veg • ≤ ₹500',
    allergen: 'No Peanuts',
    allergens: ['peanut'],
    budget: 500,
  },
  {
    location: 'Road No. 36, Jubilee Hills, Hyderabad',
    city: 'Hyderabad',
    lat: 17.4326,
    lng: 78.4071,
    dietCode: 'eggetarian' as const,
    diet: 'Eggetarian • ≤ ₹500',
    allergen: 'No Cashews',
    allergens: ['cashew'],
    budget: 500,
  },
  {
    location: 'Pali Hill, Bandra West, Mumbai',
    city: 'Mumbai',
    lat: 19.0705,
    lng: 72.8299,
    dietCode: 'jain' as const,
    diet: 'Jain • ≤ ₹450',
    allergen: 'No Onion / Garlic',
    allergens: [],
    budget: 450,
  },
]

const stages = [
  { code: 'PLACED', sub: 'Order received by restaurant' },
  { code: 'ACCEPTED', sub: 'Kitchen confirmed • Assigning rider' },
  { code: 'PREPARING', sub: 'Chef is packing your order • 18 mins' },
  { code: 'OUT_FOR_DELIVERY', sub: 'Rider is 1.1 km away • 8 mins' },
  { code: 'DELIVERED', sub: 'Delivered safely • Enjoy your meal!' },
]

const suggestions = [
  'Suggest veg fast food near me',
  'Show quick bites under ₹200',
  'What spicy veg options are nearby?',
  'Show me desserts near me',
]

export default function Home() {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [cart, setCart] = useState<any>(null)
  const [confirm, setConfirm] = useState<{
    pending: boolean
    total: number
    confirmationId: string
    etaMinutes: number
    message: string
  } | null>(null)
  const [token, setToken] = useState<string>('')
  const [profile, setProfile] = useState(profiles[0])
  const [orderStage, setOrderStage] = useState<number>(0)
  const [orderId, setOrderId] = useState<string | null>(null)
  const [llmStatus, setLlmStatus] = useState('Connecting…')
  const messagesEndRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, confirm])

  async function createTokenForProfile(p = profile) {
    const res = await fetch('/api/eval/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        diet: p.dietCode,
        allergens: p.allergens,
        city: p.city,
        budget: p.budget,
        address: p.location,
        lat: p.lat,
        lng: p.lng,
      }),
    })
    if (!res.ok) throw new Error(`Token creation failed (${res.status})`)
    const data = await res.json()
    const t = data.token as string
    setToken(t)
    localStorage.setItem('twiggy_token', t)
    return t
  }

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const t = await createTokenForProfile(profiles[0])
        if (cancelled) return
        setMessages([
          {
            id: 'welcome',
            role: 'system',
            content:
              'Hi! I’m Twiggy Genie 👋 Tell me what you’re craving — e.g. "suggest veg fast food near me" — and I’ll check your location, show photos of nearby places and dishes, and help you order right here.',
          },
        ])
        const cartRes = await fetch('/api/cart', {
          headers: { Authorization: `Bearer ${t}` },
        })
        if (cartRes.ok) setCart(await cartRes.json())
      } catch {
        if (cancelled) return
        setMessages([
          {
            id: 'welcome',
            role: 'system',
            content:
              'Could not connect to the Twiggy backend. Run `npx tsx src/api/index.ts` in the project root (port 4000), then refresh.',
          },
        ])
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function authHeaders(t = token) {
    return { Authorization: `Bearer ${t}` }
  }

  async function fetchCart(t = token) {
    if (!t) return
    const res = await fetch('/api/cart', { headers: authHeaders(t) })
    if (!res.ok) return
    setCart(await res.json())
  }

  async function clearCart() {
    if (!token) return
    await fetch('/api/cart', { method: 'DELETE', headers: authHeaders() })
    await fetchCart()
    setConfirm(null)
  }

  async function addDish(dishId: string, dishName: string) {
    if (!token || loading) return
    setLoading(true)
    try {
      const res = await fetch('/api/cart/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ dishId, quantity: 1 }),
      })
      let data = await res.json()
      // Single restaurant per cart: offer to switch restaurants instead of failing silently.
      if (!res.ok && data.reason === 'mixed_restaurant') {
        const proceed = window.confirm(
          `${data.error} Clear your cart and start a fresh order with "${dishName}"?`,
        )
        if (proceed) {
          await fetch('/api/cart', { method: 'DELETE', headers: authHeaders() })
          const retry = await fetch('/api/cart/add', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders() },
            body: JSON.stringify({ dishId, quantity: 1 }),
          })
          data = await retry.json()
          if (retry.ok) {
            setMessages((msgs) => [
              ...msgs,
              {
                id: String(Date.now()),
                role: 'assistant',
                content: `✅ Cleared your previous cart and added **${dishName}**. Review it on the right and hit “Place Order” when ready.`,
              },
            ])
            if (data.cart) setCart(data.cart)
            return
          }
        }
      }
      setMessages((msgs) => [
        ...msgs,
        {
          id: String(Date.now()),
          role: 'assistant',
          content: res.ok
            ? `✅ Added **${dishName}** to your cart. Review it on the right and hit “Place Order” when ready.`
            : `⚠️ ${data.error || 'Could not add that dish.'}`,
        },
      ])
      if (res.ok && data.cart) setCart(data.cart)
    } finally {
      setLoading(false)
    }
  }

  async function previewOrder() {
    if (!token) return
    const res = await fetch('/api/orders/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({}),
    })
    const data = await res.json()
    if (data.ok && data.confirmationId) {
      setConfirm({
        pending: true,
        total: data.total,
        confirmationId: data.confirmationId,
        etaMinutes: data.etaMinutes,
        message: data.message,
      })
      return
    }
    if (data.reason === 'budget_over_2000') {
      const ok = window.confirm(data.message || 'Your order is above ₹2,000. Proceed?')
      if (ok) {
        const res2 = await fetch('/api/orders/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify({ confirmHighBudget: true }),
        })
        const data2 = await res2.json()
        if (data2.ok && data2.confirmationId) {
          setConfirm({
            pending: true,
            total: data2.total,
            confirmationId: data2.confirmationId,
            etaMinutes: data2.etaMinutes,
            message: data2.message,
          })
        } else {
          setMessages((msgs) => [
            ...msgs,
            { id: String(Date.now()), role: 'assistant', content: data2.message || 'Could not preview order.' },
          ])
        }
      }
      return
    }
    setMessages((msgs) => [
      ...msgs,
      { id: String(Date.now()), role: 'assistant', content: data.error || data.message || 'Could not preview order.' },
    ])
  }

  async function placeOrder() {
    if (!confirm?.confirmationId || !token) return
    setLoading(true)
    const res = await fetch('/api/orders/place', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ confirmationId: confirm.confirmationId }),
    })
    setLoading(false)
    const data = await res.json()
    if (data.orderId) {
      setConfirm(null)
      setOrderId(data.orderId)
      setOrderStage(0)
      setMessages((msgs) => [
        ...msgs,
        {
          id: String(Date.now()),
          role: 'assistant',
          content: `✅ Order #${data.orderId} placed! Total ₹${data.total}. Status: ${data.status}.`,
        },
      ])
      await fetchCart()
    } else {
      setMessages((msgs) => [
        ...msgs,
        { id: String(Date.now()), role: 'assistant', content: data.error || 'Could not place order.' },
      ])
    }
  }

  async function runChat(text: string, context?: Record<string, unknown>) {
    if (!text.trim() || loading) return
    setInput('')
    setLoading(true)
    setMessages((msgs) => [
      ...msgs,
      { id: String(Date.now()), role: 'user', content: text },
    ])

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ message: text, context }),
      })
      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({}))
        setMessages((msgs) => [
          ...msgs,
          { id: String(Date.now()), role: 'assistant', content: err.error || 'Agent error.' },
        ])
        return
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let assistantContent = ''
      const assistantId = String(Date.now())
      setMessages((msgs) => [
        ...msgs,
        { id: assistantId, role: 'assistant', content: '', toolCalls: [], options: [] },
      ])

      const patch = (fn: (m: ChatMessage) => ChatMessage) =>
        setMessages((msgs) => msgs.map((m) => (m.id === assistantId ? fn(m) : m)))

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const parts = buffer.split('\n\n')
        buffer = parts.pop() ?? ''
        for (const part of parts) {
          const line = part.split('\n').find((l) => l.startsWith('data: '))
          if (!line) continue
          try {
            const evt = JSON.parse(line.slice(6))
            if (evt.type === 'meta') {
              setLlmStatus(evt.llm ? String(evt.model || 'Gemini') : 'Deterministic')
              patch((m) => ({ ...m, llm: Boolean(evt.llm), model: evt.model }))
            } else if (evt.type === 'tools') {
              patch((m) => ({ ...m, toolCalls: evt.traces || [] }))
            } else if (evt.type === 'text') {
              assistantContent += (assistantContent ? ' ' : '') + evt.text
              patch((m) => ({ ...m, content: assistantContent }))
            } else if (evt.type === 'options') {
              patch((m) => ({
                ...m,
                options: evt.options || [],
                location: evt.location,
                filters: evt.filters,
                model: evt.model,
              }))
            } else if (evt.type === 'order_placed') {
              setOrderId(evt.orderId)
              setOrderStage(0)
              setConfirm(null)
            } else if (evt.type === 'done') {
              if (evt.token) {
                setToken(evt.token)
                localStorage.setItem('twiggy_token', evt.token)
              }
              if (evt.cart) setCart(evt.cart)
              if (evt.confirm) {
                setConfirm({
                  pending: true,
                  total: evt.total,
                  confirmationId: evt.confirmationId,
                  etaMinutes: evt.etaMinutes,
                  message: evt.message,
                })
              }
            }
          } catch {
            // ignore malformed event
          }
        }
      }
    } catch {
      setMessages((msgs) => [
        ...msgs,
        { id: String(Date.now()), role: 'assistant', content: 'Sorry, something went wrong.' },
      ])
    } finally {
      setLoading(false)
      const t = localStorage.getItem('twiggy_token') || token
      if (t) await fetchCart(t)
    }
  }

  const currentStage = stages[orderStage]

  return (
    <div className="min-h-[1024px] flex flex-col max-w-[1440px] mx-auto px-gutter-md lg:px-gutter-lg py-gutter-md gap-gutter-md">
      {/* Top App Bar */}
      <header className="bg-surface-container-low rounded-xl px-gutter-lg py-gutter-md flex flex-wrap items-center justify-between gap-gutter-md">
        <div className="flex items-center gap-gutter-md">
          <div className="w-10 h-10 rounded-lg bg-primary text-on-primary flex items-center justify-center shrink-0">
            <span className="material-symbols-outlined text-headline-md" aria-hidden="true">auto_awesome</span>
          </div>
          <div>
            <div className="flex items-center gap-gutter-sm">
              <h1 className="font-headline text-headline-md text-on-surface">Twiggy Genie</h1>
              <span className="px-gutter-sm py-gutter-xs rounded-full bg-surface-variant text-on-surface-variant font-mono text-mono-sm">MCP /mcp</span>
              <span className="px-gutter-sm py-gutter-xs rounded-full bg-primary-container text-on-primary-container font-mono text-mono-sm">{llmStatus}</span>
            </div>
            <div className="flex items-center gap-gutter-xs text-on-surface-variant">
              <span className="material-symbols-outlined text-label-lg text-primary" aria-hidden="true">location_on</span>
              <span id="header-location" className="font-body text-label-sm text-on-surface-variant">{profile.location}</span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-gutter-sm">
          <span className="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded-full bg-surface-variant text-on-surface-variant">
            <span className="material-symbols-outlined text-label-lg text-primary" aria-hidden="true" style={{ fontVariationSettings: "'FILL' 1" }}>verified_user</span>
            <span id="guardrail-diet-text" className="font-body text-label-sm">{profile.diet}</span>
          </span>
          <span className="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded-full bg-error-container text-on-error-container">
            <span className="material-symbols-outlined text-label-lg" aria-hidden="true">block</span>
            <span id="guardrail-allergen-text" className="font-body text-label-sm">{profile.allergen}</span>
          </span>
          <button
            id="switch-profile-btn"
            type="button"
            className="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface hover:bg-surface-container transition-colors duration-state-change ease-state-change cursor-pointer"
            onClick={async () => {
              const idx = profiles.findIndex((p) => p.location === profile.location)
              const next = profiles[(idx + 1) % profiles.length]
              setProfile(next)
              setConfirm(null)
              setOrderId(null)
              setOrderStage(0)
              setCart(null)
              try {
                const t = await createTokenForProfile(next)
                setMessages((msgs) => [
                  ...msgs,
                  { id: String(Date.now()), role: 'system', content: `Switched profile: ${next.diet} in ${next.city}. Fresh user, location and guardrails active.` },
                ])
                await fetchCart(t)
              } catch {
                setMessages((msgs) => [...msgs, { id: String(Date.now()), role: 'system', content: 'Could not switch profile (backend not reachable?).' }])
              }
            }}
          >
            <span className="material-symbols-outlined text-label-lg text-on-surface-variant" aria-hidden="true">tune</span>
            <span className="font-body text-label-sm">Switch Test Profile</span>
          </button>
        </div>
      </header>

      {/* Main Split Bento Grid */}
      <main className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-start flex-1">
        {/* Left Column: Streaming Chat & MCP Trace Drawers (7/12) */}
        <section className="lg:col-span-7 bg-surface-container-low rounded-xl p-gutter-lg flex flex-col gap-gutter-md">
          <div className="flex items-center justify-between gap-gutter-sm pb-gutter-sm border-b border-outline-variant">
            <div className="flex items-center gap-gutter-sm">
              <span className="material-symbols-outlined text-title-md text-primary" aria-hidden="true">forum</span>
              <h2 className="font-headline text-title-md text-on-surface">Agent Stream</h2>
            </div>
            <span className="font-mono text-mono-sm text-on-surface-variant">{token ? `Bearer: ${token.slice(0, 18)}…` : 'Connecting…'}</span>
          </div>

          <div id="chat-stream" className="flex flex-col gap-gutter-md">
            {messages.map((m) => (
              <div key={m.id} className={m.role === 'user' ? 'flex justify-end' : 'flex flex-col gap-gutter-sm'}>
                {m.role === 'user' ? (
                  <div className="message-user">
                    <p className="font-body text-body-md text-pretty">{m.content}</p>
                  </div>
                ) : (
                  <>
                    {(m.location || m.model) && m.role === 'assistant' && (
                      <div className="flex flex-wrap items-center gap-gutter-xs">
                        {m.location && (
                          <span className="guardrail-banner">
                            <span className="material-symbols-outlined text-label-lg text-primary" aria-hidden="true">my_location</span>
                            Checked near {m.location}
                          </span>
                        )}
                        {m.model && (
                          <span className="guardrail-banner">
                            <span className="material-symbols-outlined text-label-lg text-primary" aria-hidden="true">psychology</span>
                            {m.model}
                          </span>
                        )}
                      </div>
                    )}
                    {m.toolCalls && m.toolCalls.length > 0 && (
                      <details className="mcp-drawer">
                        <summary className="mcp-drawer-summary">
                          <div className="flex items-center gap-gutter-sm">
                            <span className="material-symbols-outlined text-label-lg text-primary" aria-hidden="true">terminal</span>
                            <span className="font-mono text-mono-sm text-on-surface">
                              MCP Trace: {m.toolCalls.map((t) => t.name).join(' → ')}
                            </span>
                          </div>
                          <div className="flex items-center gap-gutter-sm">
                            <span className="px-gutter-sm py-gutter-xs rounded-full bg-surface-variant text-on-surface-variant font-mono text-mono-sm tabular-nums">
                              {m.toolCalls.length} tools
                            </span>
                            <span className="material-symbols-outlined text-label-lg text-on-surface-variant" aria-hidden="true">expand_more</span>
                          </div>
                        </summary>
                        <div className="mcp-drawer-content">
                          {m.toolCalls.map((tc, idx) => (
                            <div key={`${tc.name}-${idx}`} className="flex items-start justify-between gap-gutter-sm">
                              <code className="font-mono text-mono-sm text-primary break-all">{tc.name}({tc.args})</code>
                              <span className="font-body text-label-sm text-on-surface-variant shrink-0 tabular-nums">{tc.ms}ms</span>
                            </div>
                          ))}
                          <div className="px-gutter-sm py-gutter-xs rounded-sm bg-error-container text-on-error-container flex items-center gap-gutter-xs">
                            <span className="material-symbols-outlined text-label-lg" aria-hidden="true">shield</span>
                            <span className="font-body text-label-sm">Guardrail: Allergen + diet + budget checks enforced in code.</span>
                          </div>
                        </div>
                      </details>
                    )}
                    <div className="message-ai">
                      <p className="font-body text-body-md text-on-surface text-pretty max-w-prose">{m.content}</p>
                    </div>

                    {/* Rich restaurant + food recommendations with photos */}
                    {m.options && m.options.length > 0 && (
                      <div className="flex flex-col gap-gutter-md">
                        {m.options.map((r) => (
                          <div key={r.id} className="restaurant-card">
                            <div className="relative">
                              <img
                                src={r.photoUrl}
                                alt={`${r.name} restaurant`}
                                className="restaurant-photo"
                                onError={(e) => { (e.currentTarget as HTMLImageElement).src = FALLBACK_RESTAURANT_PHOTO }}
                              />
                              <div className="absolute bottom-gutter-sm left-gutter-sm flex flex-wrap gap-gutter-xs">
                                {r.fastFood && (
                                  <span className="photo-badge bg-secondary text-on-secondary">Fast Food / Quick Bite</span>
                                )}
                                <span className="photo-badge bg-surface-container-lowest text-on-surface">
                                  <span className="material-symbols-outlined text-label-sm" aria-hidden="true">my_location</span>
                                  {r.distanceKm} km
                                </span>
                                <span className="photo-badge bg-surface-container-lowest text-on-surface">
                                  <span className="material-symbols-outlined text-label-sm" aria-hidden="true">schedule</span>
                                  ~{r.etaMinutes} min
                                </span>
                              </div>
                            </div>
                            <div className="p-gutter-md flex flex-col gap-gutter-sm">
                              <div className="flex items-start justify-between gap-gutter-sm">
                                <div>
                                  <h3 className="font-headline text-title-md text-on-surface">{r.name}</h3>
                                  <p className="font-body text-label-sm text-on-surface-variant">{r.cuisine} • {r.isOpen ? 'Open now' : 'Closed'}</p>
                                </div>
                                <span className="inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full bg-primary-container text-on-primary-container font-mono text-mono-sm tabular-nums">
                                  <span className="material-symbols-outlined text-label-sm" aria-hidden="true">star</span>
                                  {r.rating}
                                </span>
                              </div>
                              <div className="dish-grid">
                                {r.dishes.map((d) => (
                                  <div key={d.id} className="dish-option">
                                    <img
                                      src={d.photoUrl}
                                      alt={d.name}
                                      className="dish-photo"
                                      onError={(e) => { (e.currentTarget as HTMLImageElement).src = FALLBACK_FOOD_PHOTO }}
                                    />
                                    <div className="p-gutter-sm flex flex-col gap-gutter-xs flex-1">
                                      <div className="font-title text-body-md text-on-surface leading-snug">{d.name}</div>
                                      <div className="flex flex-wrap items-center gap-gutter-xs font-body text-label-sm text-on-surface-variant">
                                        <span className="font-headline text-title-md text-primary">₹{d.price}</span>
                                        <span>• ~{d.etaMinutes} min</span>
                                        <span>• {d.vegType}</span>
                                        {d.jainFriendly && <span className="px-gutter-xs rounded-full bg-primary-container text-on-primary-container text-mono-sm">Jain</span>}
                                        {d.spiceLevel >= 3 && <span className="text-secondary">🌶️ {d.spiceLevel}/5</span>}
                                      </div>
                                      {d.allergens.length > 0 && (
                                        <div className="font-label text-mono-sm text-on-surface-variant">Contains: {d.allergens.join(', ')}</div>
                                      )}
                                      <button
                                        type="button"
                                        className="chip-action self-start mt-auto"
                                        disabled={loading}
                                        onClick={() => addDish(d.id, d.name)}
                                      >
                                        <span className="material-symbols-outlined text-label-lg text-primary" aria-hidden="true">add_shopping_cart</span>
                                        <span className="font-body text-label-sm">Add to cart</span>
                                      </button>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            ))}
            {confirm && (
              <div className="flex flex-col gap-gutter-sm">
                <div className="bg-surface-container rounded-md border border-outline-variant px-gutter-md py-gutter-sm flex items-center justify-between gap-gutter-sm">
                  <div className="flex items-center gap-gutter-sm">
                    <span className="material-symbols-outlined text-label-lg text-primary" aria-hidden="true">payment</span>
                    <span className="font-mono text-mono-sm text-on-surface">preview_order → confirmation issued</span>
                  </div>
                </div>
                <div className="bg-surface-container-lowest rounded-lg p-gutter-md border border-primary">
                  <p className="font-body text-body-md text-on-surface">{confirm.message}</p>
                </div>
                <div className="flex items-center gap-gutter-sm mt-gutter-sm">
                  <button className="btn-primary" onClick={() => placeOrder()}>
                    <span className="material-symbols-outlined text-title-md" aria-hidden="true">verified</span>
                    <span className="font-body text-label-lg">Confirm & Place Order • ₹{confirm.total}</span>
                  </button>
                  <button className="btn-icon" onClick={() => setConfirm(null)}>
                    <span className="material-symbols-outlined text-label-lg" aria-hidden="true">cancel</span>
                  </button>
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          <div className="flex flex-wrap gap-gutter-xs" aria-label="Suggested prompts">
            {suggestions.map((s) => (
              <button
                key={s}
                type="button"
                className="chip-action"
                disabled={loading}
                onClick={() => runChat(s)}
              >
                <span className="material-symbols-outlined text-label-sm text-primary" aria-hidden="true">auto_awesome</span>
                <span className="font-body text-label-sm">{s}</span>
              </button>
            ))}
          </div>

          <div className="chat-input">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && runChat(input)}
              placeholder="Ask for veg fast food near me, or add a dish…"
              disabled={loading}
              className="input-field"
            />
            <button onClick={() => runChat(input)} disabled={loading} className="btn-primary">
              {loading ? '…' : 'Send'}
            </button>
          </div>
        </section>

        {/* Right Column: Live Cart & Order Tracker (5/12) */}
        <aside className="lg:col-span-5 flex flex-col gap-gutter-lg">
          <section className="bg-surface-container-low rounded-xl p-gutter-lg flex flex-col gap-gutter-md">
            <div className="flex items-center justify-between gap-gutter-sm pb-gutter-sm border-b border-outline-variant">
              <div className="flex items-center gap-gutter-sm">
                <span className="material-symbols-outlined text-title-md text-secondary" aria-hidden="true">shopping_cart</span>
                <h2 className="font-headline text-title-md text-on-surface">Live Cart</h2>
              </div>
              {cart?.restaurantName && (
                <span className="font-label text-label-sm text-on-surface-variant">{cart.restaurantName}</span>
              )}
            </div>

            {!cart || cart.itemCount === 0 ? (
              <div className="flex flex-col items-center justify-center py-gutter-xl">
                <span className="material-symbols-outlined text-headline-lg text-on-surface-variant" aria-hidden="true">remove_shopping_cart</span>
                <p className="font-body text-body-md text-on-surface-variant text-center mt-gutter-sm">Your cart is empty. Pick a dish from the chat to get started.</p>
              </div>
            ) : (
              <>
                {cart.items.map((item: any) => (
                  <div key={item.id} className="dish-card">
                    <div className="flex gap-gutter-sm">
                      <img
                        src={item.photoUrl || FALLBACK_FOOD_PHOTO}
                        alt={item.dishName}
                        className="w-14 h-14 rounded-lg object-cover shrink-0"
                        onError={(e) => { (e.currentTarget as HTMLImageElement).src = FALLBACK_FOOD_PHOTO }}
                      />
                      <div className="flex-1">
                        <div className="font-body text-body-md text-on-surface">{item.dishName} ×{item.quantity}</div>
                        <div className="flex items-center gap-gutter-xs text-label-sm text-on-surface-variant mt-gutter-xs flex-wrap">
                          <span>₹{item.unitPrice} each</span>
                          <span>•</span>
                          <span>{item.vegType}</span>
                          <span>•</span>
                          <span>spice {item.spiceLevel}/5</span>
                          {item.allergens.length ? (
                            <span>• allergens: {item.allergens.join(', ')}</span>
                          ) : null}
                        </div>
                      </div>
                      <span className="font-headline text-title-md text-primary tabular-nums">₹{item.lineTotal}</span>
                    </div>
                  </div>
                ))}
                <div className="pt-gutter-sm border-t border-outline-variant flex items-center justify-between">
                  <span className="font-body text-body-md text-on-surface">Total</span>
                  <span className="font-headline text-headline-md text-on-surface">₹{cart.total}</span>
                </div>
                <div className="flex items-center gap-gutter-sm">
                  <button
                    onClick={previewOrder}
                    disabled={!cart || cart.itemCount === 0 || loading}
                    className="flex-1 inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-gutter-sm rounded-full bg-primary text-on-primary hover:bg-primary-container transition-colors duration-state-change ease-state-change cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-title-md" aria-hidden="true">verified</span>
                    <span className="font-body text-label-lg">Place Order • ₹{cart.total}</span>
                  </button>
                  <button onClick={clearCart} className="btn-icon">
                    <span className="material-symbols-outlined text-label-lg" aria-hidden="true">delete</span>
                  </button>
                </div>
              </>
            )}
          </section>

          {orderId && (
            <section className="bg-surface-container-low rounded-xl p-gutter-lg flex flex-col gap-gutter-md">
              <div className="flex items-center justify-between gap-gutter-sm pb-gutter-sm border-b border-outline-variant">
                <div className="flex items-center gap-gutter-sm">
                  <span className="material-symbols-outlined text-title-md text-secondary" aria-hidden="true">local_shipping</span>
                  <h2 className="font-headline text-title-md text-on-surface">Order Tracker</h2>
                </div>
                <span id="tracker-order-id" className="font-mono text-mono-sm text-on-surface-variant">#{orderId}</span>
              </div>

              <div className="flex items-center justify-between gap-gutter-sm">
                <div>
                  <p id="tracker-status-title" className={`font-headline text-title-md ${orderStage === 4 ? 'text-primary' : 'text-secondary'}`}>{currentStage.code}</p>
                  <p id="tracker-status-sub" className="font-body text-label-sm text-on-surface-variant">{currentStage.sub}</p>
                </div>
                <button
                  id="simulate-stage-btn"
                  type="button"
                  className="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface hover:bg-surface-container transition-colors duration-state-change ease-state-change cursor-pointer"
                  onClick={() => setOrderStage((s) => (s + 1) % stages.length)}
                >
                  <span className="material-symbols-outlined text-label-lg text-primary" aria-hidden="true">fast_forward</span>
                  <span className="font-body text-label-sm">Next Stage</span>
                </button>
              </div>

              <div className="grid grid-cols-5 gap-gutter-xs" aria-label="Order lifecycle progress">
                {stages.map((stage, i) => (
                  <div key={stage.code} className="flex flex-col gap-gutter-xs">
                    <div
                      className={`tracker-bar ${i < orderStage ? 'bg-primary' : i === orderStage ? (orderStage === 4 ? 'bg-primary' : 'bg-secondary') : 'bg-surface-container-highest'}`}
                    ></div>
                    <span className={`font-mono text-mono-sm text-center ${i < orderStage ? 'text-on-surface-variant' : i === orderStage ? (orderStage === 4 ? 'text-on-primary' : 'text-secondary') : 'text-on-surface-variant'}`}>{stage.code}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </aside>
      </main>
    </div>
  )
}
