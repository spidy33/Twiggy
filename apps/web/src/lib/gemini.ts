/**
 * Gemini client for Twiggy Genie (web agent).
 *
 * Reads GEMINI_API_KEY from Vercel/runtime env, or falls back to the project
 * root `.env` for local development (the secret is never committed).
 */

import fs from 'fs'
import path from 'path'

const DEFAULT_MODEL = 'gemini-3.5-flash-lite'
const FALLBACK_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash']

let cachedKey: string | null | undefined

function readEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!fs.existsSync(file)) return out
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*"?([^"#]*)"?\s*$/.exec(line)
    if (m) out[m[1]] = m[2].trim()
  }
  return out
}

export function getGeminiConfig(): { apiKey: string | null; model: string } {
  if (cachedKey === undefined) {
    const rootEnv = readEnvFile(path.resolve(process.cwd(), '../../.env'))
    const webEnv = readEnvFile(path.resolve(process.cwd(), '.env.local'))
    cachedKey =
      process.env.GEMINI_API_KEY || webEnv.GEMINI_API_KEY || rootEnv.GEMINI_API_KEY || null
  }
  const rootEnv = readEnvFile(path.resolve(process.cwd(), '../../.env'))
  const configured = process.env.LLM_MODEL || rootEnv.LLM_MODEL || DEFAULT_MODEL
  // Older model names (gemini-1.5-flash / 2.0-flash) are retired on current APIs.
  const model =
    configured === 'gemini-1.5-flash' ||
    configured === 'gemini-2.0-flash' ||
    configured === 'gemini-2.5-flash'
      ? DEFAULT_MODEL
      : configured
  return { apiKey: cachedKey ?? null, model }
}

export function geminiEnabled(): boolean {
  return Boolean(getGeminiConfig().apiKey)
}

async function callGemini(
  system: string,
  user: string,
  options: { json?: boolean; maxOutputTokens?: number } = {},
): Promise<{ text: string; model: string }> {
  const { apiKey, model } = getGeminiConfig()
  if (!apiKey) throw new Error('GEMINI_API_KEY is not set')

  const candidates = [model, ...FALLBACK_MODELS.filter((m) => m !== model)]
  let lastError = 'Gemini request failed'

  for (const candidate of candidates) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${candidate}:generateContent?key=${encodeURIComponent(apiKey)}`
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 25000)
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: user }] }],
          generationConfig: {
            temperature: 0.35,
            maxOutputTokens: options.maxOutputTokens ?? 1024,
            ...(options.json ? { responseMimeType: 'application/json' } : {}),
          },
        }),
      })
      clearTimeout(timer)
      const body = await res.json()
      if (!res.ok) {
        lastError = body?.error?.message || `Gemini HTTP ${res.status}`
        // Model retired / unavailable: try next candidate.
        if (res.status === 404 || res.status === 503) continue
        throw new Error(lastError)
      }
      const text = (body?.candidates?.[0]?.content?.parts ?? [])
        .filter((p: any) => typeof p.text === 'string')
        .map((p: any) => p.text)
        .join('')
        .trim()
      if (!text) throw new Error('Gemini returned an empty response')
      return { text, model: candidate }
    } catch (err: any) {
      lastError = err?.message || String(err)
      if (err?.name === 'AbortError') throw err
    }
  }
  throw new Error(lastError)
}

function extractJson(text: string): any {
  const cleaned = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
  try {
    return JSON.parse(cleaned)
  } catch {
    const start = cleaned.indexOf('{')
    const end = cleaned.lastIndexOf('}')
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1))
    throw new Error('Could not parse Gemini JSON')
  }
}

export async function geminiJson<T = any>(
  system: string,
  user: string,
  maxOutputTokens = 1024,
): Promise<{ data: T; model: string }> {
  const { text, model } = await callGemini(system, user, {
    json: true,
    maxOutputTokens,
  })
  return { data: extractJson(text) as T, model }
}

export async function geminiText(
  system: string,
  user: string,
  maxOutputTokens = 400,
): Promise<{ text: string; model: string }> {
  return callGemini(system, user, { maxOutputTokens })
}
