import { createSimpleContext } from "@novaclaw/ui/context"
import { base64Encode } from "@novaclaw/core/util/encode"
import { AgentV2 } from "@novaclaw/core/agent"
import { useResolvedSessionID } from "./session-scope"
import { batch, createEffect, createMemo, createSignal, startTransition } from "solid-js"
import { createStore } from "solid-js/store"
import { useModels } from "@/context/models"
import { useProviders } from "@/hooks/use-providers"
import { Persist, persisted } from "@/utils/persist"
import { cycleModelVariant, getConfiguredAgentVariant, resolveModelVariant } from "./model-variant"
import { useSDK } from "./sdk"
import { useSync } from "./sync"
import { useServerSDK } from "./server-sdk"
import { useLanguage } from "./language"
import { ScopedKey, type ServerScope } from "@/utils/server-scope"
import { showToast } from "@/utils/toast"
import { sameDirectory } from "@/utils/path-key"

export type ModelKey = { providerID: string; modelID: string; variant?: string }

export type PermissionMode = "plan" | "ask" | "surgical" | "bypass" | "yolo"

export type StrictChoice = { enabled: boolean; attempts?: number; wallMinutes?: number }

export type FeatureChoices = {
  quality?: boolean
  affective?: boolean
  thinkingBudget?: boolean
  surgicalEdits?: boolean
  askBeforeChanges?: boolean
  safeMode?: boolean
  contextBudget?: boolean
  memory?: boolean
  shortChat?: boolean
}

export type SessionModeChoice = "interactive" | "goal-oriented"

type State = {
  agent?: string
  model?: ModelKey
  variant?: string | null
  permissionMode?: PermissionMode
  strict?: StrictChoice
  features?: FeatureChoices
  mode?: SessionModeChoice
}

type Saved = {
  session: Record<string, State | undefined>
}

const WORKSPACE_KEY = "__workspace__"
const handoff = new Map<string, State>()

const handoffKey = (scope: ServerScope, dir: string, id: string) => ScopedKey.from(scope, dir, id)

const migrate = (value: unknown) => {
  if (!value || typeof value !== "object") return { session: {} }

  const item = value as {
    session?: Record<string, State | undefined>
    pick?: Record<string, State | undefined>
  }

  if (item.session && typeof item.session === "object") return { session: item.session }
  if (!item.pick || typeof item.pick !== "object") return { session: {} }

  return {
    session: Object.fromEntries(Object.entries(item.pick).filter(([key]) => key !== WORKSPACE_KEY)),
  }
}

const clone = (value: State | undefined) => {
  if (!value) return
  return {
    ...value,
    model: value.model ? { ...value.model } : undefined,
  } satisfies State
}

export const { use: useLocal, provider: LocalProvider } = createSimpleContext({
  name: "Local",
  init: () => {
    const sessionID = useResolvedSessionID()
    const language = useLanguage()
    const sdk = useSDK()
    const sync = useSync()
    const serverSDK = useServerSDK()
    const providers = useProviders(() => sdk().directory)
    const models = useModels()

    const id = createMemo(() => sessionID() || undefined)
    const list = createMemo(() => {
      const colleagues = sync().data.agent.filter((item) => AgentV2.isColleague({ ...item, id: item.name }))
      const governing = colleagues.find((item) => item.name === AgentV2.DEFAULT_COLLEAGUE_ID)
      return governing === undefined ? colleagues : [governing, ...colleagues.filter((item) => item !== governing)]
    })
    const connected = createMemo(() => new Set(providers.connected().map((item) => item.id)))

    const [saved, setSaved] = persisted(
      {
        ...Persist.serverWorkspace(serverSDK().scope, sdk().directory, "model-selection", ["model-selection.v1"]),
        migrate,
      },
      createStore<Saved>({
        session: {},
      }),
    )

    const [store, setStore] = createStore<{
      current?: string
      draft?: State
      last?: {
        type: "agent" | "model" | "variant"
        agent?: string
        model?: ModelKey | null
        variant?: string | null
      }
    }>({
      current: list()[0]?.name,
      draft: undefined,
      last: undefined,
    })

    const validModel = (model: ModelKey) => {
      return (
        !!providers.model(model.providerID, model.modelID) && connected().has(model.providerID) && models.enabled(model)
      )
    }

    const firstModel = (...items: Array<() => ModelKey | undefined>) => {
      for (const item of items) {
        const model = item()
        if (!model) continue
        if (validModel(model)) return model
      }
    }

    const pickAgent = (name: string | undefined) => {
      const items = list()
      if (items.length === 0) return
      if (name !== undefined) return items.find((item) => item.name === name)
      return items[0]
    }

    createEffect(() => {
      const items = list()
      if (items.length === 0) {
        if (store.current !== undefined) setStore("current", undefined)
        return
      }
      if (items.some((item) => item.name === store.current)) return
      setStore("current", items[0]?.name)
    })

    const scope = createMemo<State | undefined>(() => {
      const session = id()
      if (!session) return store.draft
      return saved.session[session] ?? handoff.get(handoffKey(serverSDK().scope, sdk().directory, session))
    })

    createEffect(() => {
      const session = id()
      if (!session) return

      const key = handoffKey(serverSDK().scope, sdk().directory, session)
      const next = handoff.get(key)
      if (!next) return
      if (saved.session[session] !== undefined) {
        handoff.delete(key)
        return
      }

      setSaved("session", session, clone(next))
      handoff.delete(key)
    })

    const configuredModel = () => {
      const configured = sync().data.config.model
      if (!configured) return
      const [providerID, modelID] = configured.split("/")
      const model = { providerID, modelID }
      if (validModel(model)) return model
    }

    const recentModel = () => {
      for (const item of models.recent.list()) {
        if (validModel(item)) return item
      }
    }

    const usableFallback = (model: ModelKey) => validModel(model) && !!models.find(model) && models.visible(model)

    const defaultModel = () => {
      for (const model of models.shown()) if (validModel(model)) return model

      const defaults = providers.default()
      for (const provider of providers.connected()) {
        const configured = defaults[provider.id]
        if (configured) {
          const model = { providerID: provider.id, modelID: configured }
          if (usableFallback(model)) return model
        }

        for (const entry of providers.models(provider.id)) {
          const model = { providerID: provider.id, modelID: entry.id }
          if (usableFallback(model)) return model
        }
      }
    }

    const fallback = createMemo<ModelKey | undefined>(() => configuredModel() ?? recentModel() ?? defaultModel())

    const agent = {
      list,
      current() {
        return pickAgent(scope()?.agent ?? store.current)
      },
    }

    const [pendingModel, setPendingModel] = createSignal<Record<string, ModelKey | null | undefined>>({})
    const clearPending = (session: string) =>
      setPendingModel((current) => {
        if (!(session in current)) return current
        const next = { ...current }
        delete next[session]
        return next
      })
    createEffect(() => {
      const session = id()
      if (!session) return
      const pending = pendingModel()[session]
      if (!(session in pendingModel())) return
      const kernel = kernelModel()
      const settled =
        (pending ?? undefined)?.providerID === kernel?.providerID &&
        (pending ?? undefined)?.modelID === kernel?.modelID &&
        (pending ?? undefined)?.variant === kernel?.variant
      if (settled) clearPending(session)
    })

    const kernelModel = (): ModelKey | undefined => {
      const session = id()
      if (!session) return undefined
      const bound = sync().session.get(session)?.model
      if (!bound) return undefined
      return {
        providerID: bound.providerID,
        modelID: bound.id,
        ...(bound.variant ? { variant: bound.variant } : {}),
      }
    }

    const pickedModel = (): ModelKey | undefined => {
      const session = id()
      if (!session) return scope()?.model
      const map = pendingModel()
      if (session in map) return map[session] ?? undefined
      return kernelModel()
    }

    const current = () => {
      const item = firstModel(
        () => pickedModel(),
        () => agent.current()?.model,
        fallback,
      )
      if (!item) return
      return models.find(item)
    }

    const override = () => pickedModel()

    const officerModel = () => {
      const bound = agent.current()?.model
      if (!bound) return undefined
      return models.find({ providerID: bound.providerID, modelID: bound.modelID })
    }
    const overridden = () => {
      const pick = override()
      if (!pick) return false
      const officer = officerModel()
      if (!officer) return true
      return pick.providerID !== officer.provider.id || pick.modelID !== officer.id
    }
    const followOfficer = () => model.set(undefined)

    const configured = () => {
      const item = agent.current()
      const model = current()
      if (!item || !model) return
      return getConfiguredAgentVariant({
        agent: { model: item.model, variant: item.variant },
        model: { providerID: model.provider.id, modelID: model.id, variants: model.variants },
      })
    }

    const selected = () => {
      if (!id()) return scope()?.variant
      return pickedModel()?.variant
    }

    const snapshot = () => {
      const model = current()
      return {
        agent: agent.current()?.name,
        model: model ? { providerID: model.provider.id, modelID: model.id } : undefined,
        variant: selected(),
        permissionMode: scope()?.permissionMode,
        strict: scope()?.strict,
        features: scope()?.features,
        mode: scope()?.mode,
      } satisfies State
    }

    const write = (next: Partial<State>) => {
      const state = {
        ...(scope() ?? { agent: agent.current()?.name }),
        ...next,
      } satisfies State

      const session = id()
      if (session) {
        setSaved("session", session, state)
        return
      }
      setStore("draft", state)
    }

    const recent = createMemo(() => models.recent.list().map(models.find).filter(Boolean))

    const model = {
      ready: models.ready,
      current,
      override,
      officer: officerModel,
      overridden,
      recent,
      list: models.list,
      cycle(direction: 1 | -1) {
        const items = recent()
        const item = current()
        if (!item) return

        const index = items.findIndex((entry) => entry?.provider.id === item.provider.id && entry?.id === item.id)
        if (index === -1) return

        let next = index + direction
        if (next < 0) next = items.length - 1
        if (next >= items.length) next = 0

        const entry = items[next]
        if (!entry) return
        model.set({ providerID: entry.provider.id, modelID: entry.id })
      },
      set(item: ModelKey | undefined, options?: { recent?: boolean }) {
        const session = id()
        startTransition(() =>
          batch(() => {
            setStore("last", {
              type: "model",
              agent: agent.current()?.name,
              model: item ?? null,
              variant: selected(),
            })
            const fail = (error: unknown) =>
              showToast({
                variant: "error",
                title: language.t("dialog.model.switchFailed"),
                description: error instanceof Error ? error.message : String(error),
              })
            if (!item) {
              if (session === undefined) {
                write({ model: undefined, variant: undefined })
                return
              }
              setPendingModel((m) => ({ ...m, [session]: null }))
              void sdk()
                .client.v2.session.switchModel({ sessionID: session, model: null })
                .catch((error: unknown) => {
                  clearPending(session)
                  fail(error)
                })
              return
            }
            models.setVisibility(item, true)
            if (options?.recent) models.recent.push(item)
            if (session === undefined) {
              write({ model: item, variant: item.variant })
              return
            }
            setPendingModel((m) => ({ ...m, [session]: item }))
            void sdk()
              .client.v2.session.switchModel({
                sessionID: session,
                model: {
                  providerID: item.providerID,
                  id: item.modelID,
                  ...(item.variant ? { variant: item.variant } : {}),
                },
              })
              .catch((error: unknown) => {
                clearPending(session)
                fail(error)
              })
          }),
        )
      },
      visible(item: ModelKey) {
        return models.visible(item)
      },
      setVisibility(item: ModelKey, visible: boolean) {
        models.setVisibility(item, visible)
      },
      variant: {
        configured,
        selected,
        current() {
          const resolved = resolveModelVariant({
            variants: this.list(),
            selected: this.selected(),
            configured: this.configured(),
          })
          if (resolved) return resolved
          const model = current()
          if (!model) return
          const saved = models.variant.get({ providerID: model.provider.id, modelID: model.id })
          if (saved && this.list().includes(saved)) return saved
        },
        list() {
          const item = current()
          if (!item?.variants) return []
          return item.variants.map((v) => v.id)
        },
        set(value: string | undefined) {
          const session = id()
          startTransition(() =>
            batch(() => {
              const item = current()
              setStore("last", {
                type: "variant",
                agent: agent.current()?.name,
                model: item ? { providerID: item.provider.id, modelID: item.id } : null,
                variant: value ?? null,
              })
              if (item) {
                models.variant.set({ providerID: item.provider.id, modelID: item.id }, value ?? undefined)
              }
              if (session === undefined) {
                write({ variant: value ?? null })
                return
              }
              if (!item) return
              const next: ModelKey = {
                providerID: item.provider.id,
                modelID: item.id,
                ...(value ? { variant: value } : {}),
              }
              setPendingModel((m) => ({ ...m, [session]: next }))
              void sdk()
                .client.v2.session.switchModel({
                  sessionID: session,
                  model: { providerID: item.provider.id, id: item.id, ...(value ? { variant: value } : {}) },
                })
                .catch((error: unknown) => {
                  clearPending(session)
                  showToast({
                    variant: "error",
                    title: language.t("dialog.model.switchFailed"),
                    description: error instanceof Error ? error.message : String(error),
                  })
                })
            }),
          )
        },
        cycle() {
          const items = this.list()
          if (items.length === 0) return
          this.set(
            cycleModelVariant({
              variants: items,
              selected: this.selected(),
              configured: this.configured(),
            }),
          )
        },
      },
    }

    const permissionMode = {
      current: (): PermissionMode => scope()?.permissionMode ?? "bypass",
      set(value: PermissionMode) {
        write({ permissionMode: value })
      },
    }

    const strict = {
      current: (): StrictChoice | undefined => scope()?.strict,
      set(value: StrictChoice | undefined) {
        write({ strict: value })
      },
    }

    const features = {
      current: (): FeatureChoices | undefined => scope()?.features,
      set(value: FeatureChoices | undefined) {
        write({ features: value })
      },
    }

    const mode = {
      current: (): SessionModeChoice | undefined => scope()?.mode,
      set(value: SessionModeChoice | undefined) {
        write({ mode: value })
      },
    }

    const result = {
      slug: createMemo(() => base64Encode(sdk().directory)),
      model,
      agent,
      permissionMode,
      strict,
      features,
      mode,
      session: {
        reset() {
          setStore("draft", undefined)
        },
        promote(dir: string, session: string) {
          const next = clone(snapshot())
          if (!next) return

          if (sameDirectory(dir, sdk().directory)) {
            setSaved("session", session, next)
            setStore("draft", undefined)
            return
          }

          handoff.set(handoffKey(serverSDK().scope, dir, session), next)
          setStore("draft", undefined)
        },
        restore(msg: { sessionID: string; agent: string; model: ModelKey }) {
          const session = id()
          if (!session) return
          if (msg.sessionID !== session) return
          if (saved.session[session] !== undefined) return
          if (handoff.has(handoffKey(serverSDK().scope, sdk().directory, session))) return

          setSaved("session", session, {
            agent: msg.agent,
            model: msg.model,
            variant: msg.model?.variant ?? null,
          })
        },
      },
    }
    return result
  },
})
