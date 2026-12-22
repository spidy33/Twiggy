'use client'

import { useState, useEffect, useRef } from 'react'

export default function Home() {
  const [messages, setMessages] = useState<{
    id: string
    role: 'user' | 'assistant' | 'system'
    content: string
    toolCalls?: Array<{ name: string; args: unknown; result?: unknown; error?: string }>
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
  const [userToken, setUserToken] = useState<string | null>(null)
  const [authMode, setAuthMode] = useState<'login' | 'chat'>('login')
  const messagesEndRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, confirm])

  /* ---------- Auth ---------- */

  async function signupOrLogin(
    diet: string,
    city: string,
    allergens: string[],
    budget: number,
  ) {
    const res = await fetch('/api/twiggy/eval/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diet, allergens, city, budget }),
    })
    const data = await res.json()
    if (data.token) {
      setUserToken(data.token)
      setAuthMode('chat')
      fetchCart()
    } else {
      alert('Signup failed: ' + JSON.stringify(data))
    }
  }

  /* ---------- Cart ---------- */

  async function fetchCart() {
    if (!userToken) return
    const res = await fetch('/api/twiggy/cart', {
      headers: { Authorization: `Bearer ${userToken}` },
    })
    const data = await res.json()
    setCart(data)
  }

  async function addToCart(dishId: string) {
    if (!userToken) return
    const res = await fetch('/api/twiggy/cart/add', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userToken}`,
      },
      body: JSON.stringify({ dishId, quantity: 1 }),
    })
    if (res.ok) {
      setMessages((msgs) => [
        ...msgs,
        { id: String(Date.now()), role: 'assistant', content: 'Added to your cart.' },
      ])
      fetchCart()
    } else {
      const err = await res.json()
      setMessages((msgs) => [
        ...msgs,
        {
          id: String(Date.now()),
          role: 'assistant',
          content: err.error || 'Could not add to cart.',
        },
      ])
    }
  }

  async function clearCart() {
    if (!userToken) return
    await fetch('/api/twiggy/cart', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userToken}` },
    })
    setCart(null)
    setConfirm(null)
  }

  /* ---------- Order flow ---------- */

  async function previewOrder() {
    if (!userToken) return
    const res = await fetch('/api/twiggy/orders/preview', {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}` },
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

  async function placeOrder(confirmationId: string) {
    if (!userToken) return
    setLoading(true)
    const res = await fetch('/api/twiggy/orders/place', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userToken}`,
      },
      body: JSON.stringify({ confirmationId }),
    })
    setLoading(false)
    const data = await res.json()
    if (data.orderId) {
      setConfirm(null)
      setMessages((msgs) => [
        ...msgs,
        {
          id: String(Date.now()),
          role: 'assistant',
          content: `✅ Order placed! Order #${data.orderId} — ${data.restaurant.name}, total ₹${data.total}, ETA ${data.etaMinutes} min. Status: ${data.status}.`,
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

  /* ---------- Chat (agent) ---------- */

  async function sendMessage() {
    if (!input.trim() || !userToken) return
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
          Authorization: `Bearer ${userToken}`,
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

  /* ---------- Render: login ---------- */

  if (authMode === 'login') {
    return (
      <div className="auth-box">
        <h2>Welcome to Twiggy Genie</h2>
        <p>Create a test profile to start ordering.</p>
        <label>Diet</label>
        <select className="w-full p-2 border border-slate-200 rounded mb-4" defaultValue="veg">
          <option value="veg">Vegetarian</option>
          <option value="non-veg">Non-Vegetarian</option>
          <option value="jain">Jain</option>
          <option value="eggetarian">Eggetarian</option>
        </select>
        <label>City</label>
        <select className="w-full p-2 border border-slate-200 rounded mb-4" defaultValue="Bengaluru">
          <option value="Bengaluru">Bengaluru</option>
          <option value="Mumbai">Mumbai</option>
          <option value="Delhi">Delhi</option>
          <option value="Hyderabad">Hyderabad</option>
          <option value="Chennai">Chennai</option>
          <option value="Pune">Pune</option>
        </select>
        <label>Allergens (comma-separated)</label>
        <input className="w-full p-2 border border-slate-200 rounded mb-4" defaultValue="peanut" placeholder="e.g. peanut, dairy" />
        <label>Default Budget (₹)</label>
        <input className="w-full p-2 border border-slate-200 rounded mb-6" type="number" defaultValue="500" />
        <button className="w-full p-2 bg-indigo-600 text-white rounded font-semibold" onClick={() => {
          // Inline signup with default values
          signupOrLogin('veg', 'Bengaluru', ['peanut'], 500)
        }}>
          Start Chatting
        </button>
        <p>
          Get a test token via <code>POST /api/eval/token</code> with profile{' '}
          {JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 })}
        </p>
      </div>
    )
  }

  /* ---------- Render: chat ---------- */

  return (
    <div className="app">
      <div className="chat-panel">
        <div className="chat-header">
          <span className="dot"></span> Twiggy Genie
        </div>
        <div className="chat-messages">
          {messages.length === 0 && (
            <div className="msg system">
              Hi! I'm Twiggy Genie. Tell me what you'd like to order — e.g. &quot;order
              something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm
              vegetarian&quot;
            </div>
          )}
          {messages.map((m) => (
            <div key={m.id} className={`msg ${m.role}`}>
              {m.role === 'user' ? 'You: ' : m.role === 'system' ? '' : 'Genie: '}
              {m.content}
            </div>
          ))}
          {confirm && (
            <div className="confirm-banner">
              <div>
                {confirm.message}
                <br />
                Total ₹{confirm.total} • ETA {confirm.etaMinutes} min
              </div>
              <div>
                <button className="primary" onClick={() => placeOrder(confirm.confirmationId)}>
                  Confirm &amp; Place Order
                </button>
                <button className="secondary" onClick={() => setConfirm(null)}>
                  Cancel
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
          />
          <button onClick={sendMessage} disabled={loading} className="primary">
            {loading ? '…' : 'Send'}
          </button>
        </div>
      </div>
      <div className="cart-panel">
        <div className="cart-header">
          <span>Your Cart</span>
          <button onClick={clearCart} style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: 14 }}>
            Clear
          </button>
        </div>
        <div className="cart-content">
          {!cart || cart.itemCount === 0 ? (
            <div className="cart-empty">Your cart is empty.</div>
          ) : (
            <>
              <div>From: {cart.restaurantName}</div>
              {cart.items.map((item: any) => (
                <div key={item.id} className="cart-item">
                  <div className="cart-item-info">
                    <div className="cart-item-name">{item.dishName} ×{item.quantity}</div>
                    <div className="cart-item-meta">
                      ₹{item.unitPrice} each • {item.vegType} • spice {item.spiceLevel}/5 • {item.prepMinutes} min prep
                      {item.allergens.length ? ` • allergens: ${item.allergens.join(', ')}` : ''}
                    </div>
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
        <div className="cart-total">
          <span>Total</span>
          <span>₹{cart?.total ?? 0}</span>
        </div>
        <div className="cart-actions">
          <button onClick={previewOrder} disabled={!cart || cart.itemCount === 0 || loading} className="primary">
            Preview Order
          </button>
          <button>Track Orders</button>
        </div>
      </div>
    </div>
  )
}
