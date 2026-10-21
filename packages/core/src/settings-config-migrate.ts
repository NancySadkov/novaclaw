export * as SettingsConfigMigrate from "./settings-config-migrate"

import { Effect } from "effect"
import { Log } from "@novaclaw/schema/log"
import type { Commands } from "./session/runner/quality"
import { QualityProvision } from "./session/runner/quality-provision"
import { AgentConfigStore } from "./agent-config-store"
import { CatalogStore } from "./catalog-store"
import { ConfigAgent } from "./config/agent"
import { ConfigProvider } from "./config/provider"
import { ConfigStoreWrite } from "./config-store-write"
import { ProviderV2 } from "./provider"


export const migrateQualityCommands = Effect.fn("SettingsConfigMigrate.migrateQualityCommands")(function* () {
  const store = yield* AgentConfigStore.Service
  const notes: string[] = []
  for (const [officerID, layers] of Object.entries(yield* store.agents())) {
    let changed = false
    const repaired = layers.map((layer) => {
      const quality = layer.qualityConfig
      if (quality?.commands === undefined) return layer
      const result = QualityProvision.migrateCommands(quality.commands as Commands)
      if (result.repairs.length === 0) return layer
      changed = true
      notes.push(...result.repairs.map((repair) => `${officerID}: ${repair.note}`))
      return { ...layer, qualityConfig: { ...quality, commands: result.commands } } as ConfigAgent.Info
    })
    if (changed) yield* store.setLayers(officerID, repaired)
  }
  if (notes.length === 0) return notes
  yield* Log.event("config.settings.migrated", { "config.notice": notes.join("\n") })
  return notes
})

export const migrateInlineCredentials = Effect.fn("SettingsConfigMigrate.migrateInlineCredentials")(function* () {
  const catalog = yield* CatalogStore.Service
  const layers = yield* catalog.providers()
  const moved: Record<string, string> = {}
  const endpoints = new Set<string>()
  const rewritten: [string, ConfigProvider.Info[]][] = []

  for (const [id, list] of Object.entries(layers)) {
    let changed = false
    const next = list.map((layer) => {
      const group = ConfigStoreWrite.relocateInlineCredentials(layer as unknown as Record<string, unknown>)
      const url = typeof layer.api?.url === "string" ? layer.api.url : undefined
      let touched = group.keys.length > 0
      let models = layer.models
      if (models !== undefined) {
        let modelsChanged = false
        const strippedModels = Object.fromEntries(
          Object.entries(models).map(([modelID, model]) => {
            const result = ConfigStoreWrite.relocateInlineCredentials(model as unknown as Record<string, unknown>)
            if (result.keys.length === 0) return [modelID, model]
            modelsChanged = true
            if (url !== undefined) for (const key of result.keys) moved[url] = moved[url] ?? key
            return [modelID, result.entry]
          }),
        )
        if (modelsChanged) {
          models = strippedModels as typeof models
          touched = true
        }
      }
      if (!touched) return layer
      changed = true
      if (url !== undefined && group.keys.length > 0) {
        for (const key of group.keys) moved[url] = moved[url] ?? key
        endpoints.add(url)
      }
      return { ...group.entry, ...(models === undefined ? {} : { models }) } as unknown as ConfigProvider.Info
    })
    if (changed) rewritten.push([id, next])
  }

  if (Object.keys(moved).length === 0 && rewritten.length === 0) return []
  for (const [id, list] of rewritten) yield* catalog.setLayers(ProviderV2.ID.make(id), list)
  if (Object.keys(moved).length === 0) return []
  const before = yield* catalog.getCredentials()
  yield* catalog.setCredentials(ConfigStoreWrite.mergeCredentials(before, moved))
  for (const url of Object.keys(moved)) endpoints.add(url)
  const notes = [...endpoints].map(
    (url) =>
      `Your API key for ${url} was stored inside the model's own settings; it now lives with the server ` +
      `address it belongs to, unchanged.`,
  )
  yield* Log.event("config.credential.relocated", { "config.endpoints": [...endpoints] })
  return notes
})

export const migrateAll = Effect.fn("SettingsConfigMigrate.migrateAll")(function* () {
  const quality = yield* migrateQualityCommands().pipe(Effect.catchCause(() => Effect.succeed([] as string[])))
  const credentials = yield* migrateInlineCredentials().pipe(Effect.catchCause(() => Effect.succeed([] as string[])))
  return [...quality, ...credentials]
})
