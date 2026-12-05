export * as OwnVoice from "./own-voice"

export const SOURCES = ["emotion", "mood"] as const

export const is = (source: string): boolean =>
  SOURCES.some((prefix) => source === prefix || source.startsWith(`${prefix}:`))
