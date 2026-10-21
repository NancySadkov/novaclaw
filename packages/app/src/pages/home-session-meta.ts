
import { Token } from "@novaclaw/core/util/token"

export type TokenTotals = {
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  total: number
  generated: number
}

export function tokenTotals(
  sessions: readonly {
    tokens?: { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
  }[],
): TokenTotals {
  const out = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0, generated: 0 }
  for (const session of sessions) {
    const tokens = session.tokens
    if (!tokens) continue
    out.input += tokens.input ?? 0
    out.output += tokens.output ?? 0
    out.reasoning += tokens.reasoning ?? 0
    out.cacheRead += tokens.cache?.read ?? 0
    out.cacheWrite += tokens.cache?.write ?? 0
  }
  out.total = out.input + out.output + out.reasoning
  out.generated = out.output + out.reasoning
  return out
}

export const compactTokens = Token.compact
