import type { Translator } from "@/context/language"
import { formatTokenCount, parseTokenCount } from "@/utils/token-count"


type Translate = Translator

export const SAMPLING = [
  "temperature",
  "top_p",
  "top_k",
  "min_p",
  "repetition_penalty",
  "presence_penalty",
  "frequency_penalty",
] as const
export type FieldKey = (typeof SAMPLING)[number] | "context" | "maxTokens" | "images" | "thinkingBudget"

type PresetWord =
  | "precise"
  | "focused"
  | "balanced"
  | "creative"
  | "wild"
  | "off"
  | "diverse"
  | "tight"
  | "wide"
  | "light"
  | "strong"
  | "gentle"
  | "moderate"
  | "disabled"
  | "briefThought"
  | "thoroughThought"
  | "exhaustiveThought"
export type RawPreset = { num?: number; word?: PresetWord; size?: string }
export const PRESETS: Record<FieldKey, RawPreset[]> = {
  temperature: [
    {},
    { word: "precise", num: 0 },
    { word: "focused", num: 0.3 },
    { word: "balanced", num: 0.7 },
    { word: "creative", num: 1 },
    { word: "wild", num: 1.3 },
  ],
  top_p: [
    {},
    { word: "off", num: 1 },
    { word: "focused", num: 0.9 },
    { word: "balanced", num: 0.95 },
    { word: "diverse", num: 0.8 },
  ],
  top_k: [
    {},
    { word: "off", num: 0 },
    { word: "tight", num: 20 },
    { word: "balanced", num: 40 },
    { word: "wide", num: 100 },
  ],
  min_p: [
    {},
    { word: "off", num: 0 },
    { word: "light", num: 0.05 },
    { word: "balanced", num: 0.1 },
    { word: "strong", num: 0.2 },
  ],
  repetition_penalty: [
    {},
    { word: "off", num: 1 },
    { word: "gentle", num: 1.02 },
    { word: "light", num: 1.05 },
    { word: "moderate", num: 1.1 },
    { word: "strong", num: 1.2 },
  ],
  presence_penalty: [
    {},
    { word: "off", num: 0 },
    { word: "light", num: 0.3 },
    { word: "moderate", num: 0.6 },
    { word: "strong", num: 1 },
  ],
  frequency_penalty: [
    {},
    { word: "off", num: 0 },
    { word: "light", num: 0.3 },
    { word: "moderate", num: 0.6 },
    { word: "strong", num: 1 },
  ],
  context: [
    {},
    { size: "4K", num: 4096 },
    { size: "8K", num: 8192 },
    { size: "16K", num: 16384 },
    { size: "32K", num: 32768 },
    { size: "64K", num: 65536 },
    { size: "128K", num: 131072 },
    { size: "256K", num: 262144 },
    { size: "512K", num: 524288 },
    { size: "1M", num: 1048576 },
  ],
  images: [
    {},
    { size: "1", num: 1 },
    { size: "2", num: 2 },
    { size: "3", num: 3 },
    { size: "4", num: 4 },
    { size: "8", num: 8 },
    { size: "16", num: 16 },
    { size: "32", num: 32 },
  ],
  maxTokens: [
    {},
    { size: "512", num: 512 },
    { size: "1K", num: 1024 },
    { size: "2K", num: 2048 },
    { size: "4K", num: 4096 },
    { size: "8K", num: 8192 },
    { size: "16K", num: 16384 },
    { size: "32K", num: 32768 },
  ],
  thinkingBudget: [
    {},
    { word: "disabled", num: -1 },
    { word: "briefThought", num: 2048 },
    { word: "balanced", num: 6144 },
    { word: "thoroughThought", num: 16384 },
    { word: "exhaustiveThought", num: 32768 },
  ],
}

export type Opt = { id: string; num: number | undefined; label: string }

export const numFromText = (s: string): number | undefined => {
  const t = s.trim()
  if (!t) return undefined
  const n = Number(t)
  return Number.isFinite(n) ? n : parseTokenCount(t)
}

export const TOKEN_FIELDS: ReadonlySet<FieldKey> = new Set<FieldKey>(["context", "maxTokens", "thinkingBudget"])

export const shownNumber = (field: FieldKey, value: number): string =>
  TOKEN_FIELDS.has(field) && value > 0 ? formatTokenCount(value) : String(value)

export const optLabel = (p: RawPreset, t: Translate): string => {
  if (p.num === undefined) return t("settings.models.config.preset.default")
  if (p.word)
    return p.num < 0
      ? t(`settings.models.config.preset.${p.word}`)
      : `${t(`settings.models.config.preset.${p.word}`)} (${p.num})`
  if (p.size) return p.size
  return String(p.num)
}

export const optId = (p: RawPreset) => (p.num === undefined ? "default" : `v${p.num}`)

export type PresetWrite = { readonly kind: "clear" } | { readonly kind: "set"; readonly value: number }

export const presetWrite = (raw: string): PresetWrite => {
  const parsed = numFromText(raw)
  return parsed === undefined ? { kind: "clear" } : { kind: "set", value: parsed }
}
