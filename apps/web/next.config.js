/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  async rewrites() {
    return [
      // Proxy API calls to the Twiggy backend (localhost:4000 in dev)
      {
        source: '/api/twiggy/:path*',
        destination: 'http://localhost:4000/api/:path*',
      },
      // Proxy MCP calls
      {
        source: '/mcp',
        destination: 'http://localhost:4011/mcp',
      },
    ]
  },
}

module.exports = nextConfig
