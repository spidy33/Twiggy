// Twiggy MCP server — Vercel serverless function.
// Exports the Express app from src/mcp (no listening here; Vercel invokes it).
// MCP endpoint: POST/GET /api/mcp  with Authorization: Bearer <token>
export { default } from '../src/mcp/index'
