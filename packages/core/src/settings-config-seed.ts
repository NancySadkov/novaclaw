export * as SettingsConfigSeed from "./settings-config-seed"

import { type ParseError, parse } from "jsonc-parser"
import path from "node:path"
import { Cause, Effect, Exit, Option, Schema, SchemaIssue } from "effect"
import { Config } from "./config"
import { Flag } from "./flag/flag"
import { FSUtil } from "./fs-util"
import { MergePatch } from "./merge-patch"
import { SettingsConfigStore } from "./settings-config-store"
import { Log } from "@novaclaw/schema/log"

const DECODE_OPTIONS = { errors: "all", onExcessProperty: "ignore", propertyOrder: "original" } as const

export const OWN_STORE_KEYS = [
  "$schema",
  "agents",
  "commands",
  "default_agent",
  "endpoint_credentials",
  "model",
  "models",
  "references",
] as const satisfies readonly (keyof Config.Info)[]

export type SettingsKey = Exclude<keyof Config.Info, (typeof OWN_STORE_KEYS)[number]>

let settingsKeyList: readonly SettingsKey[] | undefined

export const settingsKeys = (): readonly SettingsKey[] =>
  (settingsKeyList ??= (Object.keys(Config.Info.fields) as (keyof Config.Info)[]).filter(
    (key): key is SettingsKey => !(OWN_STORE_KEYS as readonly string[]).includes(key),
  ))

export type SettingsFromStore = {
  info?: Config.Info
  skipped: SkippedConfigKey[]
}

const STORE_SOURCE = "settings store"

const PERMISSIONS_BACKSTOP = { action: "*", resource: "*", effect: "ask" } as const

export function settingsInfoFromStore(values: Record<string, unknown>): SettingsFromStore {
  const filtered: Record<string, unknown> = {}
  for (const key of settingsKeys()) if (values[key] !== undefined) filtered[key] = values[key]
  if (Object.keys(filtered).length === 0) return { skipped: [] }

  const whole = Schema.decodeUnknownExit(Config.Info)(filtered, DECODE_OPTIONS)
  if (Exit.isSuccess(whole)) return { info: whole.value, skipped: [] }

  const kept: Record<string, unknown> = {}
  const skipped: SkippedConfigKey[] = []
  for (const [key, value] of Object.entries(filtered)) {
    const one = Schema.decodeUnknownExit(Config.Info)({ [key]: value }, DECODE_OPTIONS)
    if (Exit.isSuccess(one)) {
      kept[key] = value
      continue
    }
    if (key === "permissions") {
      kept[key] = salvagePermissions(value, skipped)
      continue
    }
    skipped.push({ key, source: STORE_SOURCE, reason: decodeFailureReason(one.cause) })
  }

  const info =
    Object.keys(kept).length === 0
      ? undefined
      : Option.getOrUndefined(Schema.decodeUnknownOption(Config.Info, DECODE_OPTIONS)(kept))
  if (info === undefined && Object.keys(kept).length > 0)
    skipped.push({
      key: "*",
      source: STORE_SOURCE,
      reason:
        "the snapshot failed to decode even after per-key salvage — " +
        "every stored setting fell back to its built-in default",
    })
  return { info, skipped }
}

function salvagePermissions(value: unknown, skipped: SkippedConfigKey[]): readonly unknown[] {
  const rules: unknown[] = Array.isArray(value) ? value : []
  const usable = rules.filter((rule) =>
    Exit.isSuccess(Schema.decodeUnknownExit(Config.Info)({ permissions: [rule] }, DECODE_OPTIONS)),
  )
  const lost = rules.length - usable.length
  const what = Array.isArray(value)
    ? `${lost} of ${rules.length} permission rule${rules.length === 1 ? "" : "s"} failed validation`
    : "the stored value is not a list of permission rules"
  skipped.push({
    key: "permissions",
    source: STORE_SOURCE,
    reason:
      `${what} — the readable rules were KEPT and a fail-closed catch-all "ask" rule was prepended, ` +
      `so anything the unreadable rules may have denied now asks you instead of running unchecked`,
  })
  return [PERMISSIONS_BACKSTOP, ...usable]
}

const seedFromInfos = (infos: readonly Config.Info[]) =>
  Effect.gen(function* () {
    const store = yield* SettingsConfigStore.Service
    const encodeInfo = Schema.encodeSync(Config.Info)
    const plains = infos.map((info) => encodeInfo(info) as Record<string, unknown>)
    for (const key of settingsKeys()) {
      if (key === "permissions") {
        const rules = plains.flatMap((info) => (info.permissions as unknown[] | undefined) ?? [])
        if (rules.length > 0) yield* store.set(key, rules)
        continue
      }
      if (key === "experimental") {
        const values = plains
          .map((info) => info.experimental)
          .filter((value): value is Record<string, unknown> => value !== undefined)
        if (values.length === 0) continue
        const merged = values.reduce<unknown>((acc, value) => MergePatch.mergePatch(acc, value), undefined) as Record<
          string,
          unknown
        >
        const policies = [...values].reverse().flatMap((value) => (value.policies as unknown[] | undefined) ?? [])
        if (policies.length > 0) merged.policies = policies
        yield* store.set(key, merged)
        continue
      }
      const value = plains.findLast((info) => info[key] !== undefined)?.[key]
      if (value !== undefined) yield* store.set(key, value)
    }
  })

const NAMES = ["config.json", "novaclaw.jsonc"]

export type SkippedConfigKey = {
  key: string
  source: string
  reason: string
}

function decodeFailureReason(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause)
  if (Schema.isSchemaError(error)) {
    const messages = SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues.map((issue) => issue.message)
    if (messages.length > 0) return messages.join("; ")
  }
  return String(error)
}

function decodeText(text: string | undefined, source: string): { info?: Config.Info; skipped: SkippedConfigKey[] } {
  if (!text) return { skipped: [] }
  const errors: ParseError[] = []
  const input: unknown = parse(text, errors, { allowTrailingComma: true })
  if (errors.length)
    return { skipped: [{ key: "*", source, reason: "not valid JSON/JSONC — the whole file was skipped" }] }
  if (typeof input !== "object" || input === null || Array.isArray(input))
    return { skipped: [{ key: "*", source, reason: "config must be a JSON object — the whole file was skipped" }] }

  const whole = Schema.decodeUnknownExit(Config.Info)(input, DECODE_OPTIONS)
  if (Exit.isSuccess(whole)) return { info: whole.value, skipped: [] }

  const kept: Record<string, unknown> = {}
  const skipped: SkippedConfigKey[] = []
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    const one = Schema.decodeUnknownExit(Config.Info)({ [key]: value }, DECODE_OPTIONS)
    if (Exit.isSuccess(one)) {
      kept[key] = value
      continue
    }
    skipped.push({ key, source, reason: decodeFailureReason(one.cause) })
  }
  const info =
    Object.keys(kept).length === 0
      ? undefined
      : Option.getOrUndefined(Schema.decodeUnknownOption(Config.Info, DECODE_OPTIONS)(kept))
  return { info, skipped }
}

export function formatSkippedNotice(skipped: readonly SkippedConfigKey[]): string {
  const plural = skipped.length === 1 ? "" : "s"
  const head =
    `Config partially applied: ${skipped.length} key${plural} failed validation. Everything that ` +
    `could be read was applied — fix the below and restart to apply:`
  return [head, ...skipped.map((entry) => `  - ${entry.key} (${entry.source}): ${entry.reason}`)].join("\n")
}

export const seedFromDirectory = (globalConfigDir: string) =>
  Effect.gen(function* () {
    const store = yield* SettingsConfigStore.Service
    if (!(yield* store.isEmpty())) return [] as SkippedConfigKey[]
    const fs = yield* FSUtil.Service

    const infos: Config.Info[] = []
    const skipped: SkippedConfigKey[] = []
    for (const dir of [globalConfigDir])
      for (const name of NAMES) {
        const source = path.join(dir, name)
        const result = decodeText(yield* fs.readFileStringSafe(source), source)
        if (result.info) infos.push(result.info)
        skipped.push(...result.skipped)
      }
    const inline = decodeText(Flag.NOVACLAW_CONFIG_CONTENT, "NOVACLAW_CONFIG_CONTENT")
    if (inline.info) infos.push(inline.info)
    skipped.push(...inline.skipped)

    if (skipped.length > 0)
      yield* Log.event("config.settings.seed.skipped", { "config.notice": formatSkippedNotice(skipped) })

    if (infos.length > 0) yield* seedFromInfos(infos)
    return skipped
  })
