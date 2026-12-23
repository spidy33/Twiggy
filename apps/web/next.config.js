/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  async rewrites() {
    const backend = process.env.TWIGGY_API_URL ?? 'http://localhost:4000'
    return [
      // Proxy commerce API calls to the Twiggy backend (localhost:4000 in dev).
      // NOTE: /api/chat is a local Next.js route and takes precedence.
      { source: '/api/cart', destination: `${backend}/api/cart` },
      { source: '/api/cart/:path*', destination: `${backend}/api/cart/:path*` },
      { source: '/api/orders', destination: `${backend}/api/orders` },
      { source: '/api/orders/:path*', destination: `${backend}/api/orders/:path*` },
      { source: '/api/restaurants', destination: `${backend}/api/restaurants` },
      { source: '/api/restaurants/:path*', destination: `${backend}/api/restaurants/:path*` },
      { source: '/api/auth/:path*', destination: `${backend}/api/auth/:path*` },
      { source: '/api/eval/:path*', destination: `${backend}/api/eval/:path*` },
      { source: '/api/me', destination: `${backend}/api/me` },
      { source: '/api/twiggy/:path*', destination: `${backend}/api/:path*` },
      // Proxy MCP calls
      { source: '/mcp', destination: `${backend.replace('4000', '4011')}/mcp` },
    ]
  },
}

module.exports = nextConfig
