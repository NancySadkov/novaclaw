export * as ConfigSeedStartup from "./config-seed-startup"

import path from "path"
import { Effect } from "effect"
import { Log } from "@novaclaw/schema/log"
import { AgentConfigStore } from "./agent-config-store"
import { CatalogStore } from "./catalog-store"
import { CommandConfigStore } from "./command-config-store"
import { Flag } from "./flag/flag"
import { FSUtil } from "./fs-util"
import { ReferenceConfigStore } from "./reference-config-store"
import { SettingsConfigStore } from "./settings-config-store"
import { AgentConfigSeed } from "./agent-config-seed"
import { CatalogSeed } from "./catalog-seed"
import { CommandConfigSeed } from "./command-config-seed"
import { ReferenceConfigSeed } from "./reference-config-seed"
import { SettingsConfigMigrate } from "./settings-config-migrate"
import { SettingsConfigSeed } from "./settings-config-seed"

const NAMES = ["config.json", "novaclaw.jsonc"]

const populatedStores = Effect.gen(function* () {
  const populated: string[] = []
  if (!(yield* (yield* CatalogStore.Service).isEmpty())) populated.push("catalog")
  if (!(yield* (yield* AgentConfigStore.Service).isEmpty())) populated.push("agent")
  if (!(yield* (yield* CommandConfigStore.Service).isEmpty())) populated.push("command")
  if (!(yield* (yield* ReferenceConfigStore.Service).isEmpty())) populated.push("reference")
  if (!(yield* (yield* SettingsConfigStore.Service).isEmpty())) populated.push("settings")
  return populated
}).pipe(Effect.orElseSucceed(() => [] as string[]))

const reportIgnoredSources = (globalConfigDir: string, alreadyPopulated: readonly string[]) =>
  Effect.gen(function* () {
    if (alreadyPopulated.length === 0) return
    const fs = yield* FSUtil.Service
    const sources: string[] = []
    for (const name of NAMES) {
      const candidate = path.join(globalConfigDir, name)
      if (yield* fs.exists(candidate)) sources.push(candidate)
    }
    if (Flag.NOVACLAW_CONFIG_CONTENT) sources.push("NOVACLAW_CONFIG_CONTENT")
    if (sources.length === 0) return

    yield* Log.event("config.seed.ignored", {
      "config.path": sources.join(", "),
      "config.stores": alreadyPopulated,
    })
  })

export const seedAll = (globalConfigDir: string, home: string) =>
  Effect.gen(function* () {
    const alreadyPopulated = yield* populatedStores
    yield* CatalogSeed.seedFromDirectory(globalConfigDir).pipe(Effect.ignore)
    yield* AgentConfigSeed.seedFromDirectory(globalConfigDir).pipe(Effect.ignore)
    yield* CommandConfigSeed.seedFromDirectory(globalConfigDir).pipe(Effect.ignore)
    yield* ReferenceConfigSeed.seedFromDirectory(globalConfigDir, home).pipe(Effect.ignore)
    yield* SettingsConfigSeed.seedFromDirectory(globalConfigDir).pipe(Effect.ignore)
    yield* SettingsConfigMigrate.migrateAll().pipe(Effect.ignore)
    yield* reportIgnoredSources(globalConfigDir, alreadyPopulated).pipe(Effect.ignore)
  })
