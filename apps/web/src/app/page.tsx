'use client'

import { useState, useEffect, useRef } from 'react'

export default function Home() {
  const [messages, setMessages] = useState<{
    id: string
    role: 'user' | 'assistant' | 'system'
    content: string
    toolCalls?: Array<{ name: string; args: unknown; result?: unknown }>
  }[]>([])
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
  const [profile, setProfile] = useState({
    location: 'Road No. 36, Jubilee Hills, Hyderabad',
    diet: 'Eggetarian • ≤ ₹500',
    allergen: 'No Cashews',
    budget: 500,
  })
  const [orderStage, setOrderStage] = useState<number>(2) // 0=PLACED, 1=ACCEPTED, 2=PREPARING, 3=OUT, 4=DONE
  const [orderId, setOrderId] = useState<string | null>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)

  const profiles = [
    {
      location: 'Road No. 36, Jubilee Hills, Hyderabad',
      diet: 'Eggetarian • ≤ ₹500',
      allergen: 'No Cashews',
      budget: 500,
    },
    {
      location: '100 Feet Road, Indiranagar, Bengaluru',
      diet: 'Veg • ≤ ₹300',
      allergen: 'No Peanuts',
      budget: 300,
    },
    {
      location: 'Pali Hill, Bandra West, Mumbai',
      diet: 'Jain • ≤ ₹450',
      allergen: 'No Onion / Garlic',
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

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, confirm])

  // Auto-token: chat route auto-authenticates if no token provided
  useEffect(() => {
    if (!localStorage.getItem('twiggy_token')) {
      localStorage.setItem('twiggy_token', 'auto')
    }
    setMessages((msgs) => [
      ...msgs,
      {
        id: 'welcome',
        role: 'system',
        content: "Hi! I'm Twiggy Genie. Tell me what you'd like to order — e.g. \"order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian\"",
      },
    ])
  }, [])

  /* ---------- Cart ---------- */

  async function fetchCart() {
    const token = localStorage.getItem('twiggy_token') ?? ''
    const res = await fetch('/api/cart', {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) return
    const data = await res.json()
    setCart(data)
  }

  async function clearCart() {
    const token = localStorage.getItem('twiggy_token') ?? ''
    await fetch('/api/cart', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    })
    setCart(null)
    setConfirm(null)
  }

  /* ---------- Order flow ---------- */

  async function previewOrder() {
    const token = localStorage.getItem('twiggy_token') ?? ''
    const res = await fetch('/api/orders/preview', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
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
    } else if (data.reason === 'budget_over_2000') {
      setMessages((msgs) => [
        ...msgs,
        {
          id: String(Date.now()),
          role: 'assistant',
          content: data.message || 'Your order is above ₹2,000. Please confirm to proceed.',
        },
      ])
      setConfirm({
        pending: true,
        total: data.total,
        confirmationId: '',
        etaMinutes: data.etaMinutes,
        message: data.message || 'Confirm to proceed above ₹2,000.',
      })
    } else {
      setMessages((msgs) => [
        ...msgs,
        { id: String(Date.now()), role: 'assistant', content: data.message || 'Could not preview order.' },
      ])
    }
  }

  async function placeOrder() {
    if (!confirm?.confirmationId) return
    const token = localStorage.getItem('twiggy_token') ?? ''
    setLoading(true)
    const res = await fetch('/api/orders/place', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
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
          content: `✅ Order #${data.orderId} placed! Live status is now streaming in your Order Tracker.`,
        },
      ])
      fetchCart()
    } else {
      setMessages((msgs) => [
        ...msgs,
        { id: String(Date.now()), role: 'assistant', content: data.error || 'Could not place order.' },
      ])
    }
  }

  async function nextStage() {
    setOrderStage((s) => (s + 1) % stages.length)
  }

  /* ---------- Chat (agent) ---------- */

  async function sendMessage() {
    if (!input.trim()) return
    const userMsg = input
    setInput('')
    setLoading(true)

    setMessages((msgs) => [
      ...msgs,
      { id: String(Date.now()), role: 'user', content: userMsg },
    ])

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('twiggy_token') ?? ''}`,
        },
        body: JSON.stringify({ message: userMsg }),
      })

      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({}))
        setMessages((msgs) => [
          ...msgs,
          { id: String(Date.now()), role: 'assistant', content: err.error || 'Agent error.' },
        ])
        setLoading(false)
        return
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let assistantContent = ''

      const assistantId = String(Date.now())
      setMessages((msgs) => [
        ...msgs,
        { id: assistantId, role: 'assistant', content: '', toolCalls: [] },
      ])

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const chunk = decoder.decode(value)
        const lines = chunk.split('\n')
        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const payload = line.slice(6)
            try {
              const evt = JSON.parse(payload)
              if (evt.type === 'text') {
                assistantContent += evt.text
              } else if (evt.type === 'done') {
                if (evt.confirm) {
                  setConfirm({
                    pending: true,
                    total: evt.total,
                    confirmationId: evt.confirmationId,
                    etaMinutes: evt.etaMinutes,
                    message: evt.message,
                  })
                }
                if (evt.cart) setCart(evt.cart)
              }
            } catch {}
          }
        }

        setMessages((msgs) =>
          msgs.map((m) =>
            m.id === assistantId ? { ...m, content: assistantContent } : m,
          ),
        )
      }
    } catch (err) {
      setMessages((msgs) => [
        ...msgs,
        {
          id: String(Date.now()),
          role: 'assistant',
          content: 'Sorry, something went wrong.',
        },
      ])
    } finally {
      setLoading(false)
      fetchCart()
    }
  }

  /* ---------- Render ---------- */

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
            onClick={() => {
              const idx = profiles.findIndex((p) => p.location === profile.location)
              const next = profiles[(idx + 1) % profiles.length]
              setProfile(next)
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
            <span className="font-mono text-mono-sm text-on-surface-variant">Bearer: twg_eval_auto</span>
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
                          {m.toolCalls.map((tc) => (
                            <div key={tc.name} className="flex items-start justify-between gap-gutter-sm">
                              <code className="font-mono text-mono-sm text-primary break-all">{tc.name}({JSON.stringify(tc.args)})</code>
                              <span className="font-body text-label-sm text-on-surface-variant shrink-0 tabular-nums">~44ms</span>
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
                  <span className="font-mono text-mono-sm text-on-surface-variant">~89ms</span>
                </div>
                <div className="bg-surface-container-lowest rounded-lg p-gutter-md border border-primary">
                  <p className="font-body text-body-md text-on-surface">{confirm.message}</p>
                </div>
                <div className="flex items-center gap-gutter-sm mt-gutter-sm">
                  <button
                    className="btn-primary"
                    onClick={() => placeOrder()}
                  >
                    <span className="material-symbols-outlined text-title-md" aria-hidden="true">verified</span>
                    <span className="font-body text-label-lg">Confirm & Place Order • ₹{confirm.total}</span>
                  </button>
                  <button
                    className="btn-icon"
                    onClick={() => setConfirm(null)}
                  >
                    <span className="material-symbols-outlined text-label-lg" aria-hidden="true">cancel</span>
                  </button>
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          <div className="chat-input">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && sendMessage()}
              placeholder="What would you like to order?"
              disabled={loading}
              className="input-field"
            />
            <button onClick={sendMessage} disabled={loading} className="btn-primary">
              {loading ? '…' : 'Send'}
            </button>
          </div>
        </section>

        {/* Right Column: Live Cart & Order Tracker (5/12) */}
        <aside className="lg:col-span-5 flex flex-col gap-gutter-lg">
          {/* Live Cart Panel */}
          <section className="bg-surface-container-low rounded-xl p-gutter-lg flex flex-col gap-gutter-md">
            <div className="flex items-center justify-between gap-gutter-sm pb-gutter-sm border-b border-outline-variant">
              <div className="flex items-center gap-gutter-sm">
                <span className="material-symbols-outlined text-title-md text-secondary" aria-hidden="true">shopping_cart</span>
                <h2 className="font-headline text-title-md text-on-surface">Live Cart</h2>
              </div>
            </div>

            {!cart || cart.itemCount === 0 ? (
              <div className="flex flex-col items-center justify-center py-gutter-xl">
                <span className="material-symbols-outlined text-headline-lg text-on-surface-variant" aria-hidden="true">remove_shopping_cart</span>
                <p className="font-body text-body-md text-on-surface-variant text-center mt-gutter-sm">Your cart is empty.</p>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-gutter-xs text-on-surface-variant">
                  <span className="material-symbols-outlined text-label-lg" aria-hidden="true">restaurant</span>
                  <span className="font-body text-label-sm">{cart.restaurantName}</span>
                </div>
                {cart.items.map((item: any) => (
                  <div key={item.id} className="dish-card">
                    <div className="flex gap-gutter-sm">
                      <div className="w-12 h-12 rounded-lg bg-surface-container flex items-center justify-center">
                        <span className="material-symbols-outlined text-label-lg text-on-surface-variant" aria-hidden="true">restaurant_menu</span>
                      </div>
                      <div className="flex-1">
                        <div className="font-body text-body-md text-on-surface">{item.dishName} ×{item.quantity}</div>
                        <div className="flex items-center gap-gutter-xs text-label-sm text-on-surface-variant mt-gutter-xs">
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
                  <button
                    onClick={clearCart}
                    className="btn-icon"
                  >
                    <span className="material-symbols-outlined text-label-lg" aria-hidden="true">delete</span>
                  </button>
                </div>
              </>
            )}
          </section>

          {/* Order Tracker */}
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
                  onClick={nextStage}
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
