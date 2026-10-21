export * as CatalogSeed from "./catalog-seed"

import { type ParseError, parse } from "jsonc-parser"
import path from "node:path"
import { Effect, Option, Schema } from "effect"
import { CatalogStore } from "./catalog-store"
import { Config } from "./config"
import { ConfigProvider } from "./config/provider"
import { Flag } from "./flag/flag"
import { FSUtil } from "./fs-util"
import { ProviderV2 } from "./provider"
import { Endpoint } from "@novaclaw/schema/endpoint"
import { Log } from "@novaclaw/schema/log"

const NAMES = ["config.json", "novaclaw.jsonc"]
const DECODE_OPTIONS = { errors: "all", onExcessProperty: "ignore", propertyOrder: "original" } as const
const decodeInfo = Schema.decodeUnknownOption(Config.Info, DECODE_OPTIONS)

export const providerIdForUrl = Endpoint.providerIdForUrl

const DEFAULT_PACKAGE = "@ai-sdk/openai-compatible"

type FlatEntry = Record<string, unknown>
type Plain = Record<string, unknown>

const objectOf = (value: unknown): Plain | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Plain) : undefined

const endpointOf = (entry: FlatEntry, url: string | undefined): Plain | undefined => {
  const api = objectOf(entry.api)
  if (api !== undefined) return url === undefined ? { ...api } : { ...api, url }
  return url === undefined ? undefined : { type: "aisdk", package: DEFAULT_PACKAGE, url }
}

const channelOf = (api: Plain | undefined): string | undefined =>
  api === undefined ? undefined : `${String(api.type ?? "")}|${String(api.package ?? "")}`

const DEFAULT_CHANNEL = `aisdk|${DEFAULT_PACKAGE}`

export const groupsFromModels = (models: Record<string, unknown> | undefined): Record<string, Plain> => {
  const groups: Record<string, Plain> = {}
  for (const [modelID, raw] of Object.entries(models ?? {})) {
    if (typeof raw !== "object" || raw === null) continue
    const entry = raw as FlatEntry
    const api = objectOf(entry.api)
    const url = typeof entry.url === "string" ? entry.url : typeof api?.url === "string" ? api.url : undefined
    const endpoint = endpointOf(entry, url)
    const group = (groups[providerIdForUrl(url, modelID)] ??= { models: {} })
    if (group.api === undefined && endpoint !== undefined) group.api = endpoint
    if (group.name === undefined && typeof entry.endpointName === "string") group.name = entry.endpointName
    const declared = Array.isArray(entry.env) ? entry.env.filter((name): name is string => typeof name === "string") : []
    if (declared.length > 0)
      group.env = [...new Set([...(Array.isArray(group.env) ? group.env : []), ...declared])] as string[]
    const { url: _url, endpointName: _endpointName, env: _env, ...rest } = entry
    ;(group.models as Plain)[modelID] = rest
  }
  return groups
}

export const modelsFromGroups = (groups: Record<string, Plain>): Record<string, Plain> => {
  const models: Record<string, Plain> = {}
  for (const group of Object.values(groups)) {
    const groupApi = objectOf(group.api)
    const url = typeof groupApi?.url === "string" ? groupApi.url : undefined
    for (const [modelID, raw] of Object.entries(objectOf(group.models) ?? {})) {
      const model = objectOf(raw)
      if (model === undefined) continue
      const ownApi = objectOf(model.api)
      const { api: _api, ...rest } = model
      const effectiveUrl = typeof ownApi?.url === "string" ? ownApi.url : url
      const declared = (api: Plain | undefined) =>
        api !== undefined &&
        ((typeof api.type === "string" && api.type.length > 0) || (typeof api.id === "string" && api.id.length > 0))
      const groupChannel = channelOf(groupApi)
      const selfContained = ownApi !== undefined || (declared(groupApi) && groupChannel !== DEFAULT_CHANNEL)
      const api = selfContained
        ? { ...(groupApi ?? {}), ...(ownApi ?? {}), ...(effectiveUrl === undefined ? {} : { url: effectiveUrl }) }
        : undefined
      models[modelID] = {
        ...rest,
        ...(effectiveUrl === undefined ? {} : { url: effectiveUrl }),
        ...(declared(api) ? { api } : {}),
        ...(typeof group.name === "string" && group.name.length > 0 ? { endpointName: group.name } : {}),
        ...(Array.isArray(group.env) && group.env.length > 0 ? { env: group.env } : {}),
      }
    }
  }
  return models
}

export const derivedDefaultRef = (models: Record<string, unknown> | undefined, ref: string | undefined): string | undefined => {
  if (ref === undefined) return undefined
  if (ref.includes("/")) return ref
  const entry = objectOf(models?.[ref])
  if (entry === undefined) return ref
  const api = objectOf(entry.api)
  const url = typeof entry.url === "string" ? entry.url : typeof api?.url === "string" ? api.url : undefined
  return `${providerIdForUrl(url, ref)}/${ref}`
}

export const seedFromDirectory = (globalConfigDir: string) =>
  Effect.gen(function* () {
    const store = yield* CatalogStore.Service
    const catalogSeeded = !(yield* store.isEmpty())
    const fs = yield* FSUtil.Service

    const decodeText = (text: string | undefined): { info?: Config.Info; notice?: string } => {
      if (!text) return {}
      const errors: ParseError[] = []
      const input: unknown = parse(text, errors, { allowTrailingComma: true })
      if (errors.length)
        return { notice: `not valid JSON (${errors.length} parse error${errors.length === 1 ? "" : "s"})` }
      const decoded = Option.getOrUndefined(decodeInfo(input))
      return decoded ? { info: decoded } : { notice: "did not match the config schema" }
    }

    const loadInfo = (filepath: string) =>
      Effect.gen(function* () {
        const result = decodeText(yield* fs.readFileStringSafe(filepath))
        if (result.notice)
          yield* Log.event("config.catalog.seed.dropped", {
            "config.path": filepath,
            "config.notice": result.notice,
          })
        return result.info
      })

    const infos: Config.Info[] = []
    for (const dir of [globalConfigDir])
      for (const name of NAMES) {
        const info = yield* loadInfo(path.join(dir, name))
        if (info) infos.push(info)
      }
    const inlineResult = decodeText(Flag.NOVACLAW_CONFIG_CONTENT)
    if (inlineResult.notice)
      yield* Log.event("config.catalog.seed.dropped", {
        "config.path": "NOVACLAW_CONFIG_CONTENT",
        "config.notice": inlineResult.notice,
      })
    if (inlineResult.info) infos.push(inlineResult.info)
    if (infos.length === 0) return

    if (!catalogSeeded) {
      const layers: Record<string, ConfigProvider.Info[]> = {}
      for (const info of infos) {
        for (const [id, fragment] of Object.entries(groupsFromModels(info.models))) {
          const decoded = Schema.decodeUnknownOption(ConfigProvider.Info)(fragment)
          if (Option.isNone(decoded)) {
            yield* Log.event("config.catalog.seed.dropped", {
              "config.path": `models → endpoint "${id}"`,
              "config.notice": "did not match the endpoint-group schema",
            })
            continue
          }
          ;(layers[id] ??= []).push(decoded.value)
        }
      }
      for (const [id, endpointLayers] of Object.entries(layers))
        yield* store.setLayers(ProviderV2.ID.make(id), endpointLayers)
    }

    let defaultModel: string | undefined
    for (const info of infos) {
      const ref = derivedDefaultRef(info.models, info.model)
      if (ref !== undefined) defaultModel = ref
    }
    if (defaultModel !== undefined) yield* store.setDefaultIfEmpty(defaultModel)
  })

export const unreadableDocuments = (globalConfigDir: string) =>
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const out: { path: string; notice: string }[] = []
    for (const name of NAMES) {
      const filepath = path.join(globalConfigDir, name)
      const text = yield* fs.readFileStringSafe(filepath).pipe(Effect.orElseSucceed(() => undefined))
      if (text === undefined) continue
      const errors: ParseError[] = []
      const input: unknown = parse(text, errors, { allowTrailingComma: true })
      if (errors.length) {
        out.push({
          path: filepath,
          notice: `not valid JSON (${errors.length} parse error${errors.length === 1 ? "" : "s"})`,
        })
        continue
      }
      if (Option.getOrUndefined(decodeInfo(input)) === undefined)
        out.push({ path: filepath, notice: "did not match the config schema" })
    }
    return out as readonly { readonly path: string; readonly notice: string }[]
  })
