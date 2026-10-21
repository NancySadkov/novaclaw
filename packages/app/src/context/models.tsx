import { type Accessor, createEffect, createMemo } from "solid-js"
import { createStore } from "solid-js/store"
import { DateTime } from "luxon"
import * as Timestamp from "@novaclaw/schema/time"
import { filter, firstBy, flat, groupBy, mapValues, pipe, uniqueBy, values } from "remeda"
import { createSimpleContext } from "@novaclaw/ui/context"
import { useProviders } from "@/hooks/use-providers"
import { useServerSync } from "@/context/server-sync"
import { pruneCovers } from "./models-covers"
import { modelStoreTarget } from "./models-store"
import { persisted } from "@/utils/persist"

export type ModelKey = { providerID: string; modelID: string }

type Visibility = "show" | "hide"
type User = ModelKey & { visibility: Visibility; favorite?: boolean }
type Store = {
  user: User[]
  recent: ModelKey[]
  variant?: Record<string, string | undefined>
  removed?: string[]
}

const RECENT_LIMIT = 5

function modelKey(model: ModelKey) {
  return `${model.providerID}:${model.modelID}`
}

export const {
  use: useModels,
  provider: ModelsProvider,
  context: ModelsContext,
} = createSimpleContext({
  name: "Models",
  gate: false,
  init: (props: { directory?: Accessor<string | undefined> } = {}) => {
    const providers = useProviders(props.directory)
    const serverSync = useServerSync()

    const [store, setStore, _, ready] = persisted(
      modelStoreTarget(serverSync().scope),
      createStore<Store>({
        user: [],
        recent: [],
        variant: {},
      }),
    )

    const availableAll = createMemo(() =>
      providers.connected().flatMap((p) =>
        providers.models(p.id).map((m) => ({
          ...m,
          provider: p,
        })),
      ),
    )
    const removedSet = createMemo(() => new Set(store.removed ?? []))
    const available = createMemo(() =>
      availableAll().filter((m) => !removedSet().has(modelKey({ providerID: m.provider.id, modelID: m.id }))),
    )

    createEffect(() => {
      const listed = availableAll().map((m) => modelKey({ providerID: m.provider.id, modelID: m.id }))
      const kept = pruneCovers({ removed: store.removed ?? [], listed })
      if (kept !== undefined) setStore("removed", kept)
    })

    const release = createMemo(
      () =>
        new Map(
          available().map((model) => {
            const released = Timestamp.toEpochMillis(model.time.released)
            const parsed = released === undefined ? DateTime.invalid("invalid") : DateTime.fromMillis(released)
            return [modelKey({ providerID: model.provider.id, modelID: model.id }), parsed] as const
          }),
        ),
    )

    const latest = createMemo(() =>
      pipe(
        available(),
        filter(
          (x) =>
            Math.abs(
              (release().get(modelKey({ providerID: x.provider.id, modelID: x.id })) ?? DateTime.invalid("invalid"))
                .diffNow()
                .as("months"),
            ) < 6,
        ),
        groupBy((x) => x.provider.id),
        mapValues((models) =>
          pipe(
            models,
            groupBy((x) => x.family),
            values(),
            (groups) =>
              groups.flatMap((g) => {
                const first = firstBy(g, [(x) => x.time.released, "desc"])
                return first ? [{ modelID: first.id, providerID: first.provider.id }] : []
              }),
          ),
        ),
        values(),
        flat(),
      ),
    )

    const latestSet = createMemo(() => new Set(latest().map((x) => modelKey(x))))

    const visibility = createMemo(() => {
      const map = new Map<string, Visibility>()
      for (const item of store.user) map.set(`${item.providerID}:${item.modelID}`, item.visibility)
      return map
    })

    const list = createMemo(() =>
      available().map((m) => ({
        ...m,
        name: m.name.replace("(latest)", "").trim(),
        latest: m.name.includes("(latest)"),
      })),
    )

    const find = (key: ModelKey) => list().find((m) => m.id === key.modelID && m.provider.id === key.providerID)

    function update(model: ModelKey, state: Visibility) {
      const index = store.user.findIndex((x) => x.modelID === model.modelID && x.providerID === model.providerID)
      if (index >= 0) {
        setStore("user", index, (current) => ({ ...current, visibility: state }))
        return
      }
      setStore("user", store.user.length, { ...model, visibility: state })
    }

    const disabledInConfig = (model: ModelKey) =>
      (
        serverSync().data.config?.models as Record<string, { disabled?: boolean } | undefined> | undefined
      )?.[model.modelID]?.disabled === true

    const enabled = (model: ModelKey) => !disabledInConfig(model)

    const setEnabled = async (model: ModelKey, on: boolean) => {
      const models = serverSync().data.config?.models as
        | Record<string, Record<string, unknown> | undefined>
        | undefined
      const entry = models?.[model.modelID] ?? {}
      await serverSync().updateConfig({
        models: { [model.modelID]: { ...entry, disabled: on ? false : true } },
      } as never)
      await serverSync().refetchProviders()
    }

    const visible = (model: ModelKey) => {
      if (disabledInConfig(model)) return false
      const key = modelKey(model)
      const state = visibility().get(key)
      if (state === "hide") return false
      if (state === "show") return true
      if (latestSet().has(key)) return true
      const date = release().get(key)
      if (!date?.isValid || date.toMillis() <= 0) return true
      return false
    }

    const setVisibility = (model: ModelKey, state: boolean) => {
      update(model, state ? "show" : "hide")
    }

    const shown = createMemo(() =>
      available()
        .filter((m) => visibility().get(modelKey({ providerID: m.provider.id, modelID: m.id })) === "show")
        .map((m) => ({ providerID: m.provider.id, modelID: m.id }) satisfies ModelKey),
    )

    const push = (model: ModelKey) => {
      const uniq = uniqueBy([model, ...store.recent], (x) => `${x.providerID}:${x.modelID}`)
      if (uniq.length > RECENT_LIMIT) uniq.pop()
      setStore("recent", uniq)
    }

    const variantKey = (model: ModelKey) => `${model.providerID}/${model.modelID}`
    const getVariant = (model: ModelKey) => store.variant?.[variantKey(model)]

    const setVariant = (model: ModelKey, value: string | undefined) => {
      const key = variantKey(model)
      if (!store.variant) {
        setStore("variant", { [key]: value })
        return
      }
      setStore("variant", key, value)
    }

    const remove = (model: ModelKey) => {
      const key = modelKey(model)
      if ((store.removed ?? []).includes(key)) return
      setStore("removed", [...(store.removed ?? []), key])
    }

    return {
      ready,
      list,
      find,
      visible,
      shown,
      setVisibility,
      enabled,
      setEnabled,
      recent: {
        list: () => store.recent,
        push,
      },
      variant: {
        get: getVariant,
        set: setVariant,
      },
      remove,
    }
  },
})
