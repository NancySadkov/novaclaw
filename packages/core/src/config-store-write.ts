export * as ConfigStoreWrite from "./config-store-write"

import { Cause, Effect, Exit, Option, Schema } from "effect"
import { Log } from "@novaclaw/schema/log"
import { Scratch } from "./scratch"
import { AgentV2 } from "./agent"
import { NamelessIds } from "./agent/nameless-ids"
import { AgentConfigStore } from "./agent-config-store"
import { AgentRemoval } from "./agent/removal"
import { AgentReassignment } from "./agent/reassignment"
import { AgentLifecycle } from "./agent/lifecycle"
import { AgentWorkspace } from "./agent/workspace"
import { CatalogSeed } from "./catalog-seed"
import { CatalogStore } from "./catalog-store"
import { CommandConfigStore } from "./command-config-store"
import { Config } from "./config"
import { ConfigAgent } from "./config/agent"
import { ConfigCommand } from "./config/command"
import { ConfigProvider } from "./config/provider"
import { EndpointURL } from "./config/endpoint-url"
import { ConfigReference } from "./config/reference"
import { Database } from "./database/database"
import * as InstancePath from "./database/instance-path"
import { Watcher } from "./filesystem/watcher"
import { ModelPrune } from "./catalog/model-prune"
import { MergePatch } from "./merge-patch"
import { CommunityConsent } from "./community/consent"
import { CommunityDht } from "./community/dht"
import { Offline } from "./offline"
import { ProviderV2 } from "./provider"
import { ReferenceConfigStore } from "./reference-config-store"
import { SettingsConfigSeed } from "./settings-config-seed"
import { SettingsConfigStore } from "./settings-config-store"


export const mergePatch = MergePatch.mergePatch

function collapseLayers<A>(
  existing: readonly A[],
  fragment: A,
  encode: (layer: A) => unknown,
  decode: (value: unknown) => Option.Option<A>,
): A[] {
  if (existing.length === 0) return [fragment]
  const folded = [...existing, fragment].reduce<unknown>(
    (merged, layer) => mergePatch(merged, encode(layer)),
    undefined,
  )
  const decoded = decode(folded)
  return Option.isSome(decoded) ? [decoded.value] : [...existing, fragment]
}

const providerCodec = {
  encode: Schema.encodeSync(ConfigProvider.Info),
  decode: Schema.decodeUnknownOption(ConfigProvider.Info),
}
const agentCodec = {
  encode: Schema.encodeSync(ConfigAgent.Info),
  decode: Schema.decodeUnknownOption(ConfigAgent.Info),
}
const commandCodec = {
  encode: Schema.encodeSync(ConfigCommand.Info),
  decode: Schema.decodeUnknownOption(ConfigCommand.Info),
}
const referenceCodec = {
  encode: Schema.encodeSync(ConfigReference.Entry),
  decode: Schema.decodeUnknownOption(ConfigReference.Entry),
}

const encodeInfo = (info: Config.Info) => Schema.encodeSync(Config.Info)(info) as Record<string, unknown>

export const NOT_ROUTED_KEYS: ReadonlyMap<string, string> = new Map([
  [
    "$schema",
    "The JSON-schema pointer an editor uses to complete a hand-authored novaclaw.jsonc. It describes " +
      "the FILE, not the instance — no runtime reader consults it — and it is on `Config.Info` only " +
      "so authoring a file with it does not fail the decode. Excused rather than refused because " +
      "Settings → Export WRITES one into every exported document (config-io.tsx drops the stored " +
      "keys and stamps its own), and Import PATCHes that document straight back: refusing it would " +
      "break the product's own export→import round trip. There is nothing to store — the next " +
      "export stamps it again.",
  ],
])

export const mergeCredentials = (
  stored: Record<string, string>,
  patch: Record<string, string>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries({ ...canonicalUrls(stored), ...canonicalUrls(patch) }).filter(([, value]) => value !== ""),
  )

const canonicalUrls = (credentials: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(credentials).map(([url, key]) => [EndpointURL.endpointKey(url) ?? url, key] as const),
  )

const recordOf = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

export const relocateInlineCredentials = (
  entry: Record<string, unknown>,
): { readonly entry: Record<string, unknown>; readonly keys: readonly string[] } => {
  const taken = (value: unknown) => (typeof value === "string" && value.length > 0 ? value : undefined)
  const next: Record<string, unknown> = { ...entry }
  const keys: string[] = []

  const api = recordOf(entry.api)
  const settings = recordOf(api?.settings)
  const fromSettings = taken(settings?.apiKey)
  if (settings !== undefined && fromSettings !== undefined) {
    keys.push(fromSettings)
    const { apiKey: _moved, ...rest } = settings
    next.api = { ...api, settings: rest }
  }

  const request = recordOf(entry.request)
  const body = recordOf(request?.body)
  const fromBody = taken(body?.apiKey)
  if (body !== undefined && fromBody !== undefined) {
    keys.push(fromBody)
    const { apiKey: _moved, ...rest } = body
    next.request = { ...request, body: rest }
  }

  if (Array.isArray(entry.variants)) {
    let changed = false
    const variants = entry.variants.map((raw) => {
      const variant = recordOf(raw)
      const variantBody = recordOf(variant?.body)
      const found = taken(variantBody?.apiKey)
      if (variant === undefined || variantBody === undefined || found === undefined) return raw
      keys.push(found)
      changed = true
      const { apiKey: _moved, ...rest } = variantBody
      return { ...variant, body: rest }
    })
    if (changed) next.variants = variants
  }

  return { entry: next, keys }
}

export const unroutedKeys = (patch: Config.Info, consumed: ReadonlySet<string>): string[] => {
  const values = patch as unknown as Record<string, unknown>
  return Object.keys(values).filter(
    (key) => values[key] !== undefined && !consumed.has(key) && !NOT_ROUTED_KEYS.has(key),
  )
}


interface LayeredWriter<Item> {
  readonly read: () => Effect.Effect<Record<string, Item[]>>
  readonly write: (name: string, layers: Item[]) => Effect.Effect<void>
  readonly removeEntity: (name: string) => Effect.Effect<void>
}

const layeredArm = <Item, R>(spec: {
  readonly key: keyof Config.Info & string
  readonly fragments: (patch: Config.Info) => { readonly [name: string]: Item } | undefined
  readonly store: Effect.Effect<LayeredWriter<Item>, never, R>
  readonly encode: (layer: Item) => unknown
  readonly decode: (value: unknown) => Option.Option<Item>
  readonly fold?: (layers: readonly Item[]) => Item | undefined
  readonly settle?: (input: { readonly previous: Item | undefined; readonly next: readonly Item[] }) => readonly Item[]
}) => ({
  key: spec.key,
  route: (patch: Config.Info): Effect.Effect<boolean, never, R> =>
    Effect.gen(function* () {
      const fragments = spec.fragments(patch)
      if (fragments === undefined) return false
      const store = yield* spec.store
      const layers = yield* store.read()
      for (const [name, fragment] of Object.entries(fragments)) {
        const existing = layers[name] ?? []
        const merged = collapseLayers(existing, fragment, spec.encode, spec.decode)
        const settled =
          spec.settle === undefined || spec.fold === undefined
            ? merged
            : spec.settle({ previous: spec.fold(existing), next: merged })
        yield* store.write(name, settled as Item[])
      }
      return true
    }),
  remove: (rest: MergePatch.Path): Effect.Effect<boolean, never, R> =>
    Effect.gen(function* () {
      const store = yield* spec.store
      const layers = yield* store.read()
      const [name, ...inner] = rest as [string, ...string[]]
      const existing = layers[name]
      if (existing === undefined || existing.length === 0) return false
      if (inner.length === 0) {
        yield* store.removeEntity(name)
        return true
      }
      let found = false
      const next = existing.map((layer) => {
        const pruned = MergePatch.removeAt(layer, inner)
        if (pruned === undefined) return layer
        found = true
        return pruned.value as Item
      })
      if (!found) return false
      yield* store.write(name, next)
      return true
    }),
})

const LAYERED_ARMS = [
  layeredArm({
    key: "agents",
    fragments: (patch) => patch.agents,
    store: Effect.gen(function* () {
      const agents = yield* AgentConfigStore.Service
      return {
        read: () => agents.agents(),
        write: (name, layers: ConfigAgent.Info[]) => agents.setLayers(name, layers),
        removeEntity: (name) =>
          AgentV2.isProtected(name)
            ? agents.removeAgent(name)
            : AgentRemoval.announce(name).pipe(Effect.andThen(AgentConfigStore.retire(agents, name))),
      }
    }),
    ...agentCodec,
  }),
  layeredArm({
    key: "commands",
    fragments: (patch) => patch.commands,
    store: Effect.gen(function* () {
      const commands = yield* CommandConfigStore.Service
      return {
        read: () => commands.commands(),
        write: (name, layers: ConfigCommand.Info[]) => commands.setLayers(name, layers),
        removeEntity: (name) => commands.removeCommand(name),
      }
    }),
    ...commandCodec,
  }),
  layeredArm({
    key: "references",
    fragments: (patch) => patch.references,
    store: Effect.gen(function* () {
      const references = yield* ReferenceConfigStore.Service
      return {
        read: () => references.references(),
        write: (name, layers: ConfigReference.Entry[]) => references.setLayers(name, layers),
        removeEntity: (name) => references.removeReference(name),
      }
    }),
    ...referenceCodec,
  }),
]

const applyToStores = (patch: Config.Info, writer: AgentV2.ConfigWriter) =>
  Effect.gen(function* () {
    const retired = Object.keys(patch.agents ?? {}).filter((id) => AgentV2.RETIRED_ROLE_IDS.has(id))
    if (patch.default_agent && AgentV2.RETIRED_ROLE_IDS.has(patch.default_agent)) retired.push("default_agent")
    if (retired.length)
      return yield* new ConfigWriteRefused({
        keys: retired,
        message: `These internal roles have been removed: ${retired.join(", ")}. Hire an officer with a new identity instead.`,
      })
    const protectedAgents = Object.keys(patch.agents ?? {}).filter(
      (name) =>
        AgentV2.isProtected(name) &&
        AgentV2.protectedRefusedKeys((patch.agents![name] ?? {}) as Record<string, unknown>, writer).length > 0,
    )
    if (protectedAgents.length > 0) {
      const named = protectedAgents.map((name) => `"${name}"`).join(", ")
      const offenders = [
        ...new Set(
          protectedAgents.flatMap((name) =>
            AgentV2.protectedRefusedKeys((patch.agents![name] ?? {}) as Record<string, unknown>, writer),
          ),
        ),
      ]
      const tunable = [...AgentV2.PROTECTED_TUNABLE].map((key) => `"${key}"`).join(", ")
      return yield* Effect.fail(
        new ConfigWriteRefused({
          keys: protectedAgents,
          message:
            writer === "operator"
              ? `config: NOTHING was written - ${offenders.map((key) => `"${key}"`).join(", ")} ` +
                `cannot be set on ${named}. It is this instance's governing agent: it is edited like ` +
                `any other officer, but it cannot be given a project folder, retired or cloned.`
              : `config: NOTHING was written - ${named} is this instance's governing agent, and a ` +
                `write from inside the instance may only set ${tunable}. Its name, brief, model and ` +
                `access are the operator's to change, from their own surface. Every other agent ` +
                `on the roster can be edited from here, and you can create your own.`,
        }),
      )
    }
    if (patch.agents !== undefined) {
      const stored = yield* (yield* AgentConfigStore.Service).agents()
      const roster = Object.entries(stored).map(([id, layers]) => ({ id, name: AgentConfigStore.fold(layers)?.name }))
      const clash = Object.entries(patch.agents).flatMap(([id, fragment]) => {
        const name = (fragment as { readonly name?: unknown } | undefined)?.name
        if (typeof name !== "string") return []
        const holder = AgentV2.nameTakenBy(roster, name, id)
        return holder === undefined ? [] : [{ id, name: name.trim(), holder }]
      })[0]
      const named = Object.entries(patch.agents)
        .filter(([id, fragment]) => fragment !== null && fragment !== undefined && !(id in stored))
        .map(([id]) => id)
        .filter((id) => !NamelessIds.keepsItsID(id))
      if (named.length > 0)
        return yield* Effect.fail(
          new ConfigWriteRefused({
            keys: named,
            message:
              `config: NOTHING was written - a new agent's id must be nameless (agt_ and 16 hex digits, ` +
              `e.g. ${AgentV2.mintID()}), never a name like ${named.map((id) => `"${id}"`).join(", ")}. ` +
              `Put the name in "name", so the agent can change it later without its id going stale.`,
          }),
        )
      if (clash !== undefined)
        return yield* Effect.fail(
          new ConfigWriteRefused({
            keys: [clash.id],
            message:
              `config: NOTHING was written - another agent is already called "${clash.name}". ` +
              `Colleagues and the operator address agents by name, so each needs its own.`,
          }),
        )
    }
    if (writer !== "operator" && patch.agents !== undefined) {
      const stored = yield* (yield* AgentConfigStore.Service).agents()
      const owner = String(AgentV2.OWNER_ID)
      const held = Object.entries(patch.agents).filter(([name, fragment]) => {
        const next = (fragment ?? {}) as { readonly superior?: string }
        if (next.superior === undefined) return false
        if (next.superior === owner) return true
        return AgentConfigStore.fold(stored[name] ?? [])?.superior === owner
      })
      if (held.length > 0) {
        const named = held.map(([name]) => `"${name}"`).join(", ")
        return yield* Effect.fail(
          new ConfigWriteRefused({
            keys: held.map(([name]) => name),
            message:
              `config: NOTHING was written - ${named} report${held.length === 1 ? "s" : ""} to the instance ` +
              `operator. Only the operator may change an operator's officer's reporting line, and only the operator ` +
              `may hand an officer to themselves. Ask the operator to make that change from their own surface.`,
          }),
        )
      }
    }
    const consumed = new Set<string>()
    const plain = encodeInfo(patch)

    const settings = yield* SettingsConfigStore.Service
    const current = yield* settings.all()
    for (const key of SettingsConfigSeed.settingsKeys()) {
      const value = plain[key]
      if (value === undefined) continue
      yield* settings.set(key, mergePatch(current[key], value))
      consumed.add(key)
    }

    const catalog = yield* CatalogStore.Service
    const agents = yield* AgentConfigStore.Service

    const resumesUnderPause = yield* resumesBeneathNewPauses(patch)
    for (const arm of LAYERED_ARMS) if (yield* arm.route(patch)) consumed.add(arm.key)
    for (const path of resumesUnderPause) yield* AGENTS_ARM.remove(path)

    if (patch.models !== undefined) {
      const declared = plain.models as Record<string, Record<string, unknown>> | undefined
      const layers = yield* catalog.providers()
      const stored = CatalogSeed.modelsFromGroups(
        foldLayers(layers, providerCodec.encode) as Record<string, Record<string, unknown>>,
      )
      const resolved: Record<string, Record<string, unknown>> = {}
      for (const [modelID, entry] of Object.entries(declared ?? {})) {
        const existing = stored[modelID]
        const own = typeof entry.url === "string" ? entry.url : undefined
        const viaApi =
          typeof (entry.api as { url?: unknown } | undefined)?.url === "string"
            ? (entry.api as { url: string }).url
            : undefined
        const url = own ?? viaApi ?? (existing?.url as string | undefined)
        const api = entry.api ?? (existing?.api as Record<string, unknown> | undefined)
        resolved[modelID] = {
          ...entry,
          ...(url === undefined ? {} : { url }),
          ...(api === undefined ? {} : { api }),
        }
      }
      const relocated: Record<string, string> = {}
      const spelled: Record<string, string> = {}
      for (const [modelID, entry] of Object.entries(resolved)) {
        const stripped = relocateInlineCredentials(entry)
        if (stripped.keys.length === 0) continue
        resolved[modelID] = stripped.entry
        const url = typeof stripped.entry.url === "string" ? stripped.entry.url : undefined
        if (url === undefined)
          return yield* Effect.fail(
            new ConfigWriteRefused({
              keys: ["models"],
              message:
                `config: NOTHING was written — the entry for "${modelID}" carries an API key but no server ` +
                `address, so there is no endpoint to keep it on. Give the model a \`url\`, or set the key on ` +
                `the endpoint instead (Settings → this model's address).`,
            }),
          )
        for (const key of stripped.keys) {
          const known = spelled[modelID]
          if (known !== undefined && known !== key)
            return yield* Effect.fail(
              new ConfigWriteRefused({
                keys: ["models"],
                message:
                  `config: NOTHING was written — the entry for "${modelID}" carries two different API keys ` +
                  `(one inline, one elsewhere in the same entry). An endpoint keeps ONE key: a server that ` +
                  `needs two is two addresses.`,
              }),
            )
          spelled[modelID] = key
          relocated[url] = relocated[url] ?? key
        }
      }
      if (Object.keys(relocated).length > 0) {
        yield* catalog.setCredentials(mergeCredentials(yield* catalog.getCredentials(), relocated))
        yield* Log.event("config.credential.relocated", { "config.endpoints": Object.keys(relocated) })
      }

      const groups = CatalogSeed.groupsFromModels(resolved)
      if (Object.keys(groups).length > 0) {
        const targets = new Set(Object.keys(groups))
        for (const [id, fragment] of Object.entries(groups)) {
          const decoded = providerCodec.decode(fragment)
          if (Option.isNone(decoded))
            return yield* Effect.die(new Error(`config: models entry for endpoint "${id}" failed to decode`))
          yield* catalog.setLayers(
            ProviderV2.ID.make(id),
            collapseLayers(layers[id] ?? [], decoded.value, providerCodec.encode, providerCodec.decode),
          )
        }
        for (const [id, list] of Object.entries(layers)) {
          if (targets.has(id)) continue
          const moved = Object.keys(resolved).filter((modelID) =>
            list.some((layer) => Object.prototype.hasOwnProperty.call(layer.models ?? {}, modelID)),
          )
          if (moved.length === 0) continue
          let next = list
          for (const modelID of moved) next = ModelPrune.stripModel(next, modelID) ?? next
          const emptied = next.every((layer) => Object.keys(layer.models ?? {}).length === 0)
          if (emptied) yield* catalog.removeProvider(ProviderV2.ID.make(id))
          else yield* catalog.setLayers(ProviderV2.ID.make(id), next)
        }
      }
      consumed.add("models")
    }

    if (patch.model !== undefined) {
      yield* catalog.setDefault(CatalogSeed.derivedDefaultRef(plain.models as Record<string, unknown> | undefined, patch.model) ?? patch.model)
      consumed.add("model")
    }
    if (patch.default_agent !== undefined) {
      yield* agents.setDefault(patch.default_agent)
      consumed.add("default_agent")
    }
    if (patch.endpoint_credentials !== undefined) {
      yield* catalog.setCredentials(mergeCredentials(yield* catalog.getCredentials(), patch.endpoint_credentials))
      consumed.add("endpoint_credentials")
    }

    const unrouted = unroutedKeys(patch, consumed)
    if (unrouted.length > 0)
      return yield* Effect.die(
        new Error(
          `config: nothing routes ${unrouted.map((key) => `"${key}"`).join(", ")} — the whole write was ` +
            `rolled back rather than answer 200 for a key that vanished. Give the key a router arm in ` +
            `config-store-write.ts (and list it in SettingsConfigSeed.OWN_STORE_KEYS), or add it to ` +
            `NOT_ROUTED_KEYS with the reason it is accepted and discarded.`,
        ),
      )

    return consumed
  })

export const RELOAD_DOMAINS = [
  "devices",
  "instance_config",
  "agents",
  "commands",
  "references",
  "catalog",
  "formatter",
  "mcp",
  "offline",
  "watcher",
] as const
export type ReloadDomain = (typeof RELOAD_DOMAINS)[number]

export const isReloadDomain = (value: string): value is ReloadDomain =>
  (RELOAD_DOMAINS as readonly string[]).includes(value)

export const RESTART_REQUIRED_KEYS: ReadonlyMap<string, string> = new Map([])

const RELOAD_TRIGGERS: Record<ReloadDomain, readonly (keyof Config.Info)[]> = {
  offline: ["offline", "models"],
  watcher: ["watcher"],
  instance_config: ["formatter", "snapshots", "mcp"],
  agents: ["agents", "default_agent"],
  commands: ["commands"],
  references: ["references"],
  catalog: ["models", "model", "endpoint_credentials"],
  formatter: ["formatter"],
  mcp: ["mcp"],
  devices: ["devices"],
}

const PROCESS_RELOADS: Partial<Record<ReloadDomain, () => Effect.Effect<void>>> = {
  offline: () => Effect.sync(() => void Offline.reload()),
  watcher: () => Watcher.reload(),
}

const PRECEDING_DOMAINS: readonly ReloadDomain[] = ["devices", "offline", "watcher"]

interface ReloadRegistration {
  readonly reload: () => Effect.Effect<void>
}

const registered = Object.fromEntries(RELOAD_DOMAINS.map((domain) => [domain, new Set()])) as Record<
  ReloadDomain,
  Set<ReloadRegistration>
>

const dispatched = Object.fromEntries(RELOAD_DOMAINS.map((domain) => [domain, 0])) as Record<ReloadDomain, number>

export const registerReload = (domain: ReloadDomain, reload: () => Effect.Effect<void>) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const registration: ReloadRegistration = { reload }
      registered[domain].add(registration)
      return registration
    }),
    (registration) =>
      Effect.sync(() => {
        registered[domain].delete(registration)
      }),
  ).pipe(Effect.asVoid)

export function registeredReloads(domain: ReloadDomain): number {
  return registered[domain].size
}

export type Propagate = (domains: readonly ReloadDomain[], except: string | undefined) => void

const propagators = new Set<Propagate>()

export const propagateTo = (propagate: Propagate): (() => void) => {
  propagators.add(propagate)
  return () => {
    propagators.delete(propagate)
  }
}

export const refreshDomain = (domain: ReloadDomain) => refreshDomains([domain])

export function reloadsDispatched(domain: ReloadDomain): number {
  return dispatched[domain]
}

export const staleDomains = (consumed: ReadonlySet<string>): ReloadDomain[] =>
  RELOAD_DOMAINS.filter((domain) => RELOAD_TRIGGERS[domain].some((key) => consumed.has(key)))

export const restartRequired = (
  consumed: ReadonlySet<string>,
  ledger: ReadonlyMap<string, string> = RESTART_REQUIRED_KEYS,
): string[] => [...ledger.keys()].filter((key) => consumed.has(key))

type ReloadFailure = { readonly domain: ReloadDomain; readonly cause: Cause.Cause<never> }

const reloadInProcess = (domains: readonly ReloadDomain[]) =>
  Effect.gen(function* () {
    const failures: ReloadFailure[] = []
    for (const domain of RELOAD_DOMAINS) {
      if (!domains.includes(domain)) continue
      const own = PROCESS_RELOADS[domain]
      const targets = [...(own === undefined ? [] : [{ reload: own }]), ...registered[domain]]
      dispatched[domain] += targets.length
      yield* Effect.forEach(
        targets,
        (registration) =>
          Effect.suspend(registration.reload).pipe(
            Effect.exit,
            Effect.flatMap((exit) =>
              Exit.isFailure(exit)
                ? Effect.sync(() => {
                    failures.push({ domain, cause: exit.cause })
                  })
                : Effect.void,
            ),
          ),
        { discard: true, concurrency: "unbounded" },
      )
    }
    return failures
  })

const propagate = (domains: readonly ReloadDomain[], except: string | undefined) =>
  Effect.gen(function* () {
    if (domains.length === 0) return
    const faults: unknown[] = []
    for (const send of propagators) {
      try {
        send(domains, except)
      } catch (error) {
        faults.push(error)
      }
    }
    if (faults.length > 0)
      yield* Log.event("config.runtime.propagate.failed", {
        "config.domains": [...domains],
        "config.causes": faults.map((fault) => Log.fault(fault)),
      })
  })

const logReloadFailures = (failures: readonly ReloadFailure[]) => {
  const named = [...new Set(failures.map((failure) => failure.domain))].sort()
  return Log.event("config.runtime.reload.failed", {
    "config.domains": named,
    "config.causes": failures.map((failure) => Log.fault(failure.cause)),
  }).pipe(Effect.as(named))
}

const refreshDomains = (domains: readonly ReloadDomain[]) =>
  Effect.gen(function* () {
    const failures = yield* reloadInProcess(domains)
    yield* propagate(domains, undefined)
    if (failures.length === 0) return
    const named = yield* logReloadFailures(failures)
    return yield* Effect.die(
      new Error(
        `config: the write is COMMITTED and durable, but ${named.map((domain) => `"${domain}"`).join(", ")} ` +
          `could not be re-materialised, so the change is saved but NOT LIVE until this instance restarts. ` +
          `This is not a rejected write — re-sending it will not change the outcome; the logged cause names ` +
          `what failed.`,
      ),
    )
  })

export const receive = (domains: readonly string[], forwardExcept?: string) =>
  Effect.gen(function* () {
    const known = domains.filter(isReloadDomain)
    const failures = yield* reloadInProcess(known)
    if (forwardExcept !== undefined) yield* propagate(known, forwardExcept)
    if (failures.length > 0) yield* logReloadFailures(failures)
  })

const agentFolders = (names: readonly string[]): Effect.Effect<Map<string, string>, never, AgentConfigStore.Service> =>
  Effect.gen(function* () {
    const folders = new Map<string, string>()
    if (names.length === 0) return folders
    const store = yield* AgentConfigStore.Service
    const stored = yield* store.agents()
    for (const name of names) {
      const layers = stored[name] ?? []
      const declared = AgentConfigStore.fold(layers)
      folders.set(
        name,
        AgentWorkspace.folderFor({ agentID: name, directory: declared?.directory, kind: AgentV2.kindOf(declared) }),
      )
    }
    return folders
  })

const AGENTS_ARM = LAYERED_ARMS.find((arm) => arm.key === "agents")!

const resumesBeneathNewPauses = (
  patch: Config.Info,
): Effect.Effect<ReadonlyArray<MergePatch.Path>, never, AgentConfigStore.Service> =>
  Effect.gen(function* () {
    const fragments = patch.agents ?? {}
    const pausing = Object.entries(fragments)
      .filter(([, fragment]) => (fragment as { readonly disabled?: boolean } | undefined)?.disabled === true)
      .map(([name]) => name)
    if (pausing.length === 0) return []
    const stored = yield* (yield* AgentConfigStore.Service).agents()
    const nodes = AgentV2.rosterFromStored(stored)
    const cleared = new Set<string>()
    for (const root of pausing)
      for (const id of AgentV2.subtreeOf(root, nodes))
        if (id !== root && !(id in fragments) && AgentConfigStore.fold(stored[id] ?? [])?.disabled === false)
          cleared.add(id)
    return [...cleared].map((id) => [id, "disabled"] as MergePatch.Path)
  })

const effectivePauseStates = (): Effect.Effect<ReadonlySet<string>, never, AgentConfigStore.Service> =>
  Effect.gen(function* () {
    const stored = yield* (yield* AgentConfigStore.Service).agents()
    return AgentV2.effectivePausedFromStored(stored)
  })

export const apply = (patch: Config.Info, options: { readonly writer?: AgentV2.ConfigWriter } = {}) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const writer = options.writer ?? "instance"
    const foldersBefore = yield* agentFolders(Object.keys(patch.agents ?? {}))
    const pausedBefore = patch.agents === undefined ? undefined : yield* effectivePauseStates()
    const outcome = yield* db
      .transaction(() => applyToStores(patch, writer))
      .pipe(
        Effect.catchTag("ConfigStoreWrite.ConfigWriteRefused", (error) => Effect.succeed(error)),
        Effect.orDie,
      )
    if (outcome instanceof ConfigWriteRefused) return yield* Effect.fail(outcome)
    const consumed = outcome
    const deviceRefresh = consumed.has("devices")
      ? yield* refreshDomain("devices").pipe(Effect.exit)
      : Exit.succeed(undefined)
    if (consumed.has("log") || consumed.has("trash")) yield* (yield* SettingsConfigStore.Service).all()
    if (consumed.has("offline") || consumed.has("models")) {
      const before = Offline.currentPolicy()
      yield* refreshDomain("offline")
      const policy = Offline.currentPolicy()
      if (policyKey(before) !== policyKey(policy))
        yield* Log.event("config.offline.change", {
          "config.offline.enabled": policy.enabled,
          "config.offline.hosts": [...policy.allowedHosts],
        })
    }
    yield* reconcileCommunity(consumed)
    if (consumed.has("watcher")) yield* refreshDomain("watcher")
    if (consumed.has("agents")) {
      const foldersAfter = yield* agentFolders([...foldersBefore.keys()])
      for (const [agentID, from] of foldersBefore) {
        const to = foldersAfter.get(agentID)
        if (to === undefined || to === from || Scratch.sameFolder(from, to)) continue
        yield* AgentReassignment.announce({
          agentID,
          from,
          to,
          ownScratch: AgentWorkspace.isOwnScratch({ agentID, directory: to }),
        })
      }
    }
    const stuck = restartRequired(consumed)
    if (stuck.length > 0)
      yield* Log.event("config.runtime.restart.required", {
        "config.keys": stuck,
        "config.reasons": stuck.map((key) => RESTART_REQUIRED_KEYS.get(key) ?? key),
      })
    const otherRefresh = yield* refreshDomains(staleDomains(consumed).filter((domain) => !PRECEDING_DOMAINS.includes(domain))).pipe(
      Effect.exit,
    )
    if (consumed.has("agents")) {
      const pausedAfter = yield* effectivePauseStates()
      if (pausedBefore !== undefined) {
        for (const agentID of new Set([...pausedBefore, ...pausedAfter])) {
          const paused = pausedAfter.has(agentID)
          if (pausedBefore.has(agentID) !== paused) yield* AgentLifecycle.announce({ agentID, paused })
        }
      }
    }
    if (Exit.isFailure(deviceRefresh)) return yield* Effect.failCause(deviceRefresh.cause)
    if (Exit.isFailure(otherRefresh)) return yield* Effect.failCause(otherRefresh.cause)
    return consumed
  })

const bootstrapOf = (stored: unknown): { bootstrap?: ReadonlyArray<string> } => {
  const list = (stored as { dht?: { bootstrap?: unknown } } | undefined)?.dht?.bootstrap
  return Array.isArray(list) ? { bootstrap: list.filter((entry): entry is string => typeof entry === "string") } : {}
}

const announceOf = (stored: unknown): { announce?: string } => {
  const announce = (stored as { announce?: unknown } | undefined)?.announce
  return typeof announce === "string" && announce.trim() !== "" ? { announce } : {}
}

const reconcileCommunity = (consumed: ReadonlySet<string>) =>
  Effect.gen(function* () {
    if (!consumed.has("community") && !consumed.has("offline")) return
    const stored = (yield* (yield* SettingsConfigStore.Service).all())["community"]
    const gate = yield* Effect.sync(() => CommunityConsent.applied(stored, Offline.currentPolicy()))
    yield* CommunityDht.reconcile({
      participates: CommunityConsent.participates(gate),
      ...announceOf(stored),
      ...bootstrapOf(stored),
    })
  })

const policyKey = (policy: Offline.Policy) => `${policy.enabled}:${[...policy.allowedHosts].sort().join(",")}`


export interface RemovalRefusal {
  readonly path: MergePatch.Path
  readonly kind: "missing" | "refused"
  readonly reason: string
}

export class ConfigRemoveRefused extends Schema.TaggedErrorClass<ConfigRemoveRefused>()(
  "ConfigStoreWrite.ConfigRemoveRefused",
  {
    message: Schema.String,
    refusals: Schema.Array(
      Schema.Struct({
        path: Schema.Array(Schema.String),
        kind: Schema.Literals(["missing", "refused"]),
        reason: Schema.String,
      }),
    ),
  },
) {}

export class ConfigWriteRefused extends Schema.TaggedErrorClass<ConfigWriteRefused>()(
  "ConfigStoreWrite.ConfigWriteRefused",
  { message: Schema.String, keys: Schema.Array(Schema.String) },
) {}

export const refusalMessage = (refusals: readonly RemovalRefusal[]): string =>
  `config: NOTHING was removed — ${refusals
    .map((refusal) => `${MergePatch.showPath(refusal.path)}: ${refusal.reason}`)
    .join("; ")}. The whole request was rolled back rather than report success for a path that named nothing.`

export const REMOVE_REFUSED_KEYS: ReadonlyMap<string, string> = new Map([
  [
    "$schema",
    "not stored — it describes the FILE, not the instance (see NOT_ROUTED_KEYS), so there is " +
      "nothing to remove. Omit it from the next export and it is gone.",
  ],
])

const removeOne = (
  path: MergePatch.Path,
): Effect.Effect<
  { readonly key: string } | RemovalRefusal,
  never,
  | SettingsConfigStore.Service
  | CatalogStore.Service
  | AgentConfigStore.Service
  | CommandConfigStore.Service
  | ReferenceConfigStore.Service
> =>
  Effect.gen(function* () {
    const refuse = (kind: "missing" | "refused", reason: string): RemovalRefusal => ({ path, kind, reason })
    if (path.length === 0) return refuse("refused", "an empty path names nothing")
    const [key, ...rest] = path as [string, ...string[]]

    const declared = Object.prototype.hasOwnProperty.call(Config.Info.fields, key)
    if (!declared)
      return refuse("refused", `"${key}" is not a config key — GET /config for the keys this instance accepts`)

    const excused = REMOVE_REFUSED_KEYS.get(key)
    if (excused !== undefined) return refuse("refused", excused)

    const layered = LAYERED_ARMS.find((arm) => arm.key === key)
    if (layered !== undefined) {
      if (rest.length === 0)
        return refuse(
          "refused",
          `removing all of "${key}" at once is not expressible — name the entry, e.g. ["${key}", "<name>"]`,
        )
      return (yield* layered.remove(rest)) ? { key } : refuse("missing", `no such ${key} entry`)
    }

    if (key === "endpoint_credentials") {
      if (rest.length !== 1) return refuse("refused", `name the endpoint, e.g. ["endpoint_credentials", "<url>"]`)
      const catalog = yield* CatalogStore.Service
      const stored = yield* catalog.getCredentials()
      const url = rest[0]!
      if (stored[url] === undefined) return refuse("missing", `no credential is stored for "${url}"`)
      const { [url]: _removed, ...remaining } = stored
      yield* catalog.setCredentials(remaining)
      return { key }
    }

    if (key === "models") {
      if (rest.length === 0)
        return refuse("refused", `removing all of "models" at once is not expressible — name the model, e.g. ["models", "<id>"]`)
      const [modelID, ...inner] = rest
      const catalog = yield* CatalogStore.Service
      const layers = yield* catalog.providers()
      for (const [id, list] of Object.entries(layers)) {
        const folded = foldLayers({ [id]: list }, providerCodec.encode)[id] as
          | { readonly models?: Record<string, unknown> }
          | undefined
        if (folded?.models === undefined || !Object.prototype.hasOwnProperty.call(folded.models, modelID)) continue
        if (inner.length > 0) {
          let found = false
          const pruned = list.map((layer) => {
            const next = MergePatch.removeAt(layer, ["models", modelID, ...inner])
            if (next === undefined) return layer
            found = true
            return next.value as ConfigProvider.Info
          })
          if (!found) return refuse("missing", `no such value under "models.${modelID}"`)
          yield* catalog.setLayers(ProviderV2.ID.make(id), pruned)
          return { key }
        }
        const stripped = ModelPrune.stripModel(list, modelID)
        if (stripped === undefined) continue
        const emptied = stripped.every((layer) => Object.keys(layer.models ?? {}).length === 0)
        if (emptied) yield* catalog.removeProvider(ProviderV2.ID.make(id))
        else yield* catalog.setLayers(ProviderV2.ID.make(id), stripped)
        return { key }
      }
      return refuse("missing", `no such model "${modelID}"`)
    }

    if (key === "model" || key === "default_agent") {      if (rest.length > 0) return refuse("refused", `"${key}" is a single value — it has no fields to remove`)
      if (key === "model") {
        const catalog = yield* CatalogStore.Service
        if ((yield* catalog.getDefault()) === undefined) return refuse("missing", "no default model is set")
        yield* catalog.clearDefault()
      } else {
        const agents = yield* AgentConfigStore.Service
        if ((yield* agents.getDefault()) === undefined) return refuse("missing", "no default agent is set")
        yield* agents.clearDefault()
      }
      return { key }
    }

    if ((SettingsConfigSeed.settingsKeys() as readonly string[]).includes(key)) {
      const settings = yield* SettingsConfigStore.Service
      const current = yield* settings.all()
      if (current[key] === undefined) return refuse("missing", `"${key}" is not set`)
      if (rest.length === 0) {
        yield* settings.remove(key)
        return { key }
      }
      const pruned = MergePatch.removeAt(current[key], rest)
      if (pruned === undefined) return refuse("missing", `no such value under "${key}"`)
      yield* settings.set(key, pruned.value)
      return { key }
    }

    return refuse("refused", `"${key}" has no removal route — this is a NovaClaw defect, please report it`)
  })

const pruneDanglingDefaults = (removed: readonly MergePatch.Path[]) =>
  Effect.gen(function* () {
    const cleared: string[] = []
    const agentNames = removed.filter((path) => path.length === 2 && path[0] === "agents").map((path) => path[1]!)
    if (agentNames.length > 0) {
      const agents = yield* AgentConfigStore.Service
      const current = yield* agents.getDefault()
      if (current !== undefined && agentNames.includes(current)) {
        yield* agents.clearDefault()
        cleared.push("default_agent")
      }
    }
    const catalog = yield* CatalogStore.Service
    const current = yield* catalog.getDefault()
    if (current === undefined) return cleared
    const orphaned = removed.some((path) => {
      if (path[0] !== "models" || path.length !== 2) return false
      const slash = current.indexOf("/")
      return slash > 0 && current.slice(slash + 1) === path[1]
    })
    if (orphaned) {
      yield* catalog.clearDefault()
      cleared.push("model")
    }
    return cleared
  })

export interface RemovalReport {
  readonly removed: readonly MergePatch.Path[]
  readonly cleared: readonly string[]
}

export const remove = (
  paths: readonly MergePatch.Path[],
): Effect.Effect<
  RemovalReport,
  ConfigRemoveRefused,
  | Database.Service
  | SettingsConfigStore.Service
  | CatalogStore.Service
  | AgentConfigStore.Service
  | CommandConfigStore.Service
  | ReferenceConfigStore.Service
> =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const outcome = yield* db
      .transaction(() =>
        Effect.gen(function* () {
          const refusals: RemovalRefusal[] = []
          const consumed = new Set<string>()
          for (const path of paths) {
            const result = yield* removeOne(path)
            if ("kind" in result) refusals.push(result)
            else consumed.add(result.key)
          }
          if (paths.length === 0)
            refusals.push({ path: [], kind: "refused", reason: "no paths were given, so nothing was removed" })
          if (refusals.length > 0)
            return yield* Effect.fail(new ConfigRemoveRefused({ message: refusalMessage(refusals), refusals }))
          const cleared = yield* pruneDanglingDefaults(paths)
          for (const key of cleared) consumed.add(key)
          return { consumed, cleared }
        }),
      )
      .pipe(
        Effect.catchTag("ConfigStoreWrite.ConfigRemoveRefused", (error) => Effect.succeed(error)),
        Effect.orDie,
      )
    if (outcome instanceof ConfigRemoveRefused) return yield* Effect.fail(outcome)

    const { consumed, cleared } = outcome
    const deviceRefresh = consumed.has("devices")
      ? yield* refreshDomain("devices").pipe(Effect.exit)
      : Exit.succeed(undefined)
    if (consumed.has("log")) yield* (yield* SettingsConfigStore.Service).all()
    if (consumed.has("offline") || consumed.has("models")) {
      const before = Offline.currentPolicy()
      yield* refreshDomain("offline")
      const policy = Offline.currentPolicy()
      if (policyKey(before) !== policyKey(policy))
        yield* Log.event("config.offline.change", {
          "config.offline.enabled": policy.enabled,
          "config.offline.hosts": [...policy.allowedHosts],
        })
    }
    yield* reconcileCommunity(consumed)
    if (consumed.has("watcher")) yield* refreshDomain("watcher")
    const stuck = restartRequired(consumed)
    if (stuck.length > 0)
      yield* Log.event("config.runtime.restart.required", {
        "config.keys": stuck,
        "config.reasons": stuck.map((key) => RESTART_REQUIRED_KEYS.get(key) ?? key),
      })
    yield* Log.event("config.remove.applied", {
      "config.paths": paths.map(MergePatch.showPath),
      "config.cleared": cleared,
    })
    const otherRefresh = yield* refreshDomains(staleDomains(consumed).filter((domain) => !PRECEDING_DOMAINS.includes(domain))).pipe(
      Effect.exit,
    )
    if (Exit.isFailure(deviceRefresh)) return yield* Effect.failCause(deviceRefresh.cause)
    if (Exit.isFailure(otherRefresh)) return yield* Effect.failCause(otherRefresh.cause)
    return { removed: paths, cleared }
  })

function foldLayers<A>(layers: Record<string, A[]>, encode: (layer: A) => unknown) {
  const folded: Record<string, unknown> = {}
  for (const [name, list] of Object.entries(layers)) {
    folded[name] = list.reduce<unknown>((merged, layer) => mergePatch(merged, encode(layer)), undefined)
  }
  return folded
}

export const overlay = (base: Record<string, unknown>, view: "stored" | "settings" | "portable" = "stored") =>
  Effect.gen(function* () {
    const result: Record<string, unknown> = { ...base }

    const settings = yield* SettingsConfigStore.Service
    for (const [key, value] of Object.entries(yield* settings.all())) {
      if (value !== undefined) result[key] = value
    }

    const catalog = yield* CatalogStore.Service
    const endpointLayers = yield* catalog.providers()
    if (Object.keys(endpointLayers).length > 0) {
      result.models = CatalogSeed.modelsFromGroups(
        foldLayers(endpointLayers, Schema.encodeSync(ConfigProvider.Info)) as Record<string, Record<string, unknown>>,
      )
    }
    const defaultModel = yield* catalog.getDefault()
    if (defaultModel !== undefined) result.model = defaultModel
    const credentials = yield* catalog.getCredentials()
    if (Object.keys(credentials).length > 0) result.endpoint_credentials = credentials

    const agents = yield* AgentConfigStore.Service
    const agentLayers = yield* view === "settings" ? agents.configured() : agents.agents()
    if (Object.keys(agentLayers).length > 0) {
      result.agents = foldLayers(agentLayers, Schema.encodeSync(ConfigAgent.Info))
    }
    const defaultAgent = yield* agents.getDefault()
    if (defaultAgent !== undefined) result.default_agent = defaultAgent

    const commands = yield* CommandConfigStore.Service
    const commandLayers = yield* commands.commands()
    if (Object.keys(commandLayers).length > 0) {
      result.commands = foldLayers(commandLayers, Schema.encodeSync(ConfigCommand.Info))
    }

    const references = yield* ReferenceConfigStore.Service
    const referenceLayers = yield* references.references()
    if (Object.keys(referenceLayers).length > 0) {
      result.references = foldLayers(referenceLayers, Schema.encodeSync(ConfigReference.Entry))
    }

    return view === "stored"
      ? result
      : (InstancePath.mapValues(result, InstancePath.store, InstancePath.preserveProjectDirectory) as Record<
          string,
          unknown
        >)
  })
