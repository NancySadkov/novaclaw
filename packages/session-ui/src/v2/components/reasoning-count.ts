import { Token } from "@novaclaw/core/util/token"

export const compactTokens = Token.compact

export const reasoningTokenLabel = (realTokens: number | undefined, text: string): string =>
  realTokens !== undefined && realTokens > 0 ? compactTokens(realTokens) : `~${compactTokens(Token.estimate(text))}`
