import { useFilteredList } from "@novaclaw/ui/hooks"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { Switch } from "@novaclaw/ui/v2/switch-v2"
import { IconButtonV2 } from "@novaclaw/ui/v2/icon-button-v2"
import { Icon } from "@novaclaw/ui/v2/icon"
import { useDialog } from "@novaclaw/ui/context/dialog"
import {
  DragDropProvider,
  DragDropSensors,
  SortableProvider,
  closestCenter,
  createSortable,
  type DragEvent,
} from "@thisbeyond/solid-dnd"
import * as Timestamp from "@novaclaw/schema/time"
import { type Component, For, Show, createEffect, createMemo, createResource, createSignal, on, onCleanup, onMount } from "solid-js"
import type { JSX } from "solid-js"
import { useGlobal } from "@/context/global"
import { useLanguage, type Translator } from "@/context/language"
import { useModels } from "@/context/models"
import { useServer } from "@/context/server"
import { useServerSync } from "@/context/server-sync"
import { formatTokensPerSecond } from "@/utils/token-rate"
import { createSettledResource } from "@/utils/settled-resource"
import { schedulerSnapshot } from "@/utils/scheduler-api"
import { liveModelKeyBySession, placementForDeviceKey } from "@/utils/scheduler-grouping"
import { popularProviders } from "@/hooks/use-providers"
import { providerProbe, type ProbeResult } from "@/utils/fs-api"
import { reportedWrite } from "@/utils/config-write"
import { showToast } from "@/utils/toast"
import { takenNames, uniqueName } from "@/utils/model-names"
import { SettingsListV2 } from "./parts/list"
import { SettingsRowV2 } from "./parts/row"
import { DialogModelStats } from "./dialog-model-stats"
import { DialogPipeline, DialogTrainableModel } from "./dialog-pipeline"
import { healthDot } from "./officer-train"
import { DialogNewModel } from "./dialog-new-model"
import { ModelBundleIO } from "./models-io"
import { useConfirm } from "@/components/dialog-confirm"
import { scopedDirectory } from "@/utils/routing-directory"
import { applyModelOrder, modelOrderRef, moveModelOrder } from "./model-list-order"
import { GoldGlyph } from "@/components/gold-glyph"

type ModelItem = ReturnType<ReturnType<typeof useModels>["list"]>[number]

const naturalModelSort = (a: ModelItem, b: ModelItem) => {
  const aPopular = popularProviders.indexOf(a.provider.id)
  const bPopular = popularProviders.indexOf(b.provider.id)
  if (aPopular >= 0 || bPopular >= 0) {
    if (aPopular < 0) return 1
    if (bPopular < 0) return -1
    if (aPopular !== bPopular) return aPopular - bPopular
  }
  return a.provider.name.localeCompare(b.provider.name) || a.name.localeCompare(b.name)
}

export const modelProviderLabel = (name: string): string | undefined => {
  const label = name.trim()
  return /^https?:\/\//i.test(label) ? undefined : label || undefined
}

const SortableModelRow: Component<{
  item: ModelItem
  isDefault: boolean
  saving: boolean
  dragLabel: string
  dragHint: string
  defaultLabel: string
  onKeyboardMove: (direction: -1 | 1) => void
  live?: () => JSX.Element
  children: JSX.Element
}> = (props) => {
  // eslint-disable-next-line solid/reactivity -- a catalog key is stable for this keyed row's lifetime
  const sortable = createSortable(modelOrderRef(props.item))
  let dragTarget: HTMLButtonElement | undefined

  createEffect(() => {
    if (!dragTarget) return
    const activators = sortable.dragActivators
    const listeners = Object.entries(activators).map(
      ([name, listener]) => [name.startsWith("on") ? name.slice(2) : name, listener as EventListener] as const,
    )
    for (const [name, listener] of listeners) dragTarget.addEventListener(name, listener)
    onCleanup(() => {
      if (!dragTarget) return
      for (const [name, listener] of listeners) dragTarget.removeEventListener(name, listener)
    })
  })

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return
    event.preventDefault()
    props.onKeyboardMove(event.key === "ArrowUp" ? -1 : 1)
  }

  return (
    <div
      ref={sortable.ref}
      data-component="settings-v2-model-sortable"
      data-default={props.isDefault ? "true" : undefined}
      data-dragging={sortable.isActiveDraggable ? "true" : undefined}
      style={{ transform: `translate3d(${sortable.transform.x}px, ${sortable.transform.y}px, 0)` }}
    >
      <SettingsRowV2
        title={
          <div class="settings-v2-models-identity">
            <span class="models-card-mark" aria-hidden="true">
              <Icon name="cpu" size="normal" />
            </span>
            <button
              ref={dragTarget}
              type="button"
              class="settings-v2-models-drag-target"
              aria-label={props.dragLabel}
              title={props.dragHint}
              disabled={props.saving}
              onKeyDown={onKeyDown}
            >
              <span class="settings-v2-models-name">{props.item.name}</span>
              <Show when={props.isDefault}>
                <span class="settings-v2-models-default-badge">
                  <Icon name="circle-check" size="small" />
                  {props.defaultLabel}
                </span>
              </Show>
            </button>
            <Show when={props.live}>
              <span class="settings-v2-models-live" data-slot="settings-v2-models-live">
                {props.live?.()}
              </span>
            </Show>
          </div>
        }
        description={modelProviderLabel(props.item.provider.name)}
      >
        {props.children}
      </SettingsRowV2>
    </div>
  )
}

export function probeLabel(result: ProbeResult, t: Translator): string {
  const detail = result.detail ? ` · ${result.detail}` : ""
  switch (result.status) {
    case "ok": {
      const latency = result.latencyMs === undefined ? "" : ` · ${result.latencyMs} ms`
      const window =
        result.window === undefined
          ? ""
          : ` · ${t("settings.models.probe.window")} ${Math.round(result.window / 1024)}k`
      const attempts =
        result.completionAttempts && result.completionAttempts > 1 ? ` · ${result.completionAttempts} attempts` : ""
      const tools = result.capabilities
        ? ` · ${t(`settings.models.probe.tools.${result.capabilities.choice}` as never)}`
        : ""
      return `${t("settings.models.probe.ok")}${latency}${window}${attempts}${tools}${detail}`
    }
    case "unreachable":
      return `${t("settings.models.probe.unreachable")}${detail}`
    case "auth":
      return `${t("settings.models.probe.auth")}${detail}`
    case "model-missing":
      return `${t("settings.models.probe.missing")}${detail}`
    case "no-url":
      return `${t("settings.models.probe.noUrl")}${detail}`
    case "error":
      return `${t("settings.models.probe.error")}${detail}`
  }
}

export const SettingsModelsV2: Component<{
  onConfigure?: (key: { readonly providerID: string; readonly modelID: string }) => void
}> = (props) => {
  const language = useLanguage()
  const models = useModels()
  const global = useGlobal()
  const server = useServer()
  const serverSync = useServerSync()
  const dialog = useDialog()
  const confirm = useConfirm()

  const conn = createMemo(() => server.current ?? global.servers.list()[0])
  const agentName = (id: string) =>
    (serverSync().data.config?.agents as Record<string, { name?: string }> | undefined)?.[id]?.name?.trim() || id
  const ctx = createMemo(() => {
    const c = conn()
    return c ? global.ensureServerCtx(c) : undefined
  })
  const [trainables, trainablesActions] = createSettledResource(ctx, async (c) => {
    const response = await c.sdk.client.v2.train.get()
    return response.data?.pipelines ?? []
  })
  const pipelineOf = (ref: string) => trainables()?.find((pipeline) => pipeline.model === ref)
  const modelChoices = () =>
    models
      .list()
      .filter((item) => item.lora === undefined)
      .map((item) => ({ ref: modelOrderRef(item), name: item.name || item.id }))
  const openTrainable = () => {
    const current = ctx()
    if (!current) return
    dialog.push(() => <DialogTrainableModel ctx={current} models={modelChoices()} onDone={() => void trainablesActions.refetch()} />)
  }
  const [routeDir] = createResource(ctx, async (c) => {
    const p = c.sync.data.path
    if (p && scopedDirectory(p)) return scopedDirectory(p)
    const got = await c.sdk.client.path
      .get()
      .then((r) => r.data)
      .catch(() => undefined)
    return scopedDirectory(got)
  })
  const [schedulerTick, setSchedulerTick] = createSignal(0)
  const [scheduler] = createSettledResource(
    () => {
      const c = conn()
      const dir = routeDir()
      return c && dir !== undefined ? { conn: c, dir, t: schedulerTick() } : undefined
    },
    ({ conn: c, dir }) => schedulerSnapshot(c.http, { directory: dir }),
  )
  const placementOfDevice = (deviceKey: string) =>
    placementForDeviceKey(deviceKey, (ref) => serverSync().data.config.models?.[ref.id])
  const [placedModel, setPlacedModel] = createSignal<ReadonlyMap<string, string>>(new Map())
  createEffect(
    on(scheduler, (snapshot) => {
      if (snapshot === undefined) return
      const live = liveModelKeyBySession(snapshot.devices, placementOfDevice)
      const sessions = serverSync().session?.data
      setPlacedModel((previous) => {
        const next = new Map(previous)
        for (const [id, key] of live) next.set(id, key)
        for (const id of [...next.keys()]) if (!sessions?.session_working?.(id)) next.delete(id)
        return next
      })
    }),
  )
  onMount(() => {
    const timer = setInterval(() => setSchedulerTick((value) => value + 1), 5_000)
    onCleanup(() => clearInterval(timer))
  })

  const modelActivity = createMemo(() => {
    const out = new Map<string, { tps: number; agents: number }>()
    const sessions = serverSync().session?.data
    if (!sessions) return out
    const defaultRef = serverSync().data?.config?.model
    const roster = new Map((ctx()?.agents?.list() ?? []).map((agent) => [agent.id, agent]))
    const placed = placedModel()
    const schedulerRead = scheduler() !== undefined
    for (const id of Object.keys(sessions.info ?? {})) {
      const info = sessions.info[id]
      if (!info) continue
      let key = placed.get(id)
      if (key === undefined) {
        if (schedulerRead) continue
        let providerID = info.model?.providerID
        let modelID = info.model?.id
        if ((!providerID || !modelID) && info.agent) {
          const bound = roster.get(info.agent)?.model
          if (bound) {
            providerID = bound.providerID
            modelID = bound.id
          }
        }
        if ((!providerID || !modelID) && defaultRef) {
          const [provider, model] = defaultRef.split("/")
          providerID = provider
          modelID = model
        }
        if (!providerID || !modelID) continue
        key = `${providerID}:${modelID}`
      }
      const entry = out.get(key) ?? { tps: 0, agents: 0 }
      entry.tps += sessions.session_live?.(id)?.tps ?? 0
      if (sessions.session_working?.(id)) entry.agents += 1
      out.set(key, entry)
    }
    return out
  })

  const liveLabel = (item: ModelItem): string => {
    const activity = modelActivity().get(`${item.provider.id}:${item.id}`)
    if (!activity || (activity.tps <= 0 && activity.agents === 0)) return language.t("settings.models.live.idle")
    const rate = formatTokensPerSecond(activity.tps) ?? language.t("settings.models.live.idle")
    return `${rate} t/s · ${language.t("settings.models.live.using", { count: activity.agents })}`
  }

  const [probes, setProbes] = createSignal<Record<string, ProbeResult | "probing" | undefined>>({})
  const [pendingOrder, setPendingOrder] = createSignal<string[] | undefined>()
  const [savingOrder, setSavingOrder] = createSignal(false)

  async function probe(key: { providerID: string; modelID: string }) {
    const cn = conn()
    const d = routeDir()
    if (!cn || !d) return
    const id = `${key.providerID}:${key.modelID}`
    setProbes((prev) => ({ ...prev, [id]: "probing" }))
    const result = await providerProbe(cn.http, {
      directory: d,
      providerID: key.providerID,
      modelID: key.modelID,
      capabilities: true,
    }).catch((error): ProbeResult => ({ status: "error", detail: String(error).slice(0, 120) }))
    setProbes((prev) => ({ ...prev, [id]: result }))
  }

  const openNewModel = () => {
    const cn = conn()
    const d = routeDir()
    if (!cn || !d) return
    dialog.push(() => <DialogNewModel http={cn.http} directory={d} onTrainable={openTrainable} />)
  }

  const cloneModel = async (key: { providerID: string; modelID: string }, name: string) => {
    const models = serverSync().data.config?.models as Record<string, Record<string, unknown>> | undefined
    const source = models?.[key.modelID] ?? {}
    const taken = new Set(Object.keys(models ?? {}))
    let cloneID = `${key.modelID}-copy`
    for (let n = 2; taken.has(cloneID); n += 1) cloneID = `${key.modelID}-copy-${n}`
    const sourceApi = source.api as { id?: string } | undefined
    const entry = {
      ...source,
      name: uniqueName(takenNames(models), `${name} (copy)`),
      api: { ...(sourceApi ?? {}), id: sourceApi?.id ?? key.modelID },
    }
    try {
      await serverSync().updateConfig({ models: { [cloneID]: entry } } as never)
      const refreshed = await serverSync().refetchProviders()
      const visible = refreshed?.models.get(key.providerID) ?? []
      if (!visible.some((model) => model.id === cloneID)) {
        throw new Error(language.t("settings.models.new.refreshMissing", { count: 1 }))
      }
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.models.clone.toast.done", { model: entry.name }),
      })
    } catch (error) {
      showToast({
        title: language.t("settings.models.clone.toast.failed"),
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const removeModel = async (key: { providerID: string; modelID: string }, name: string) => {
    const ok = await confirm({
      title: language.t("settings.models.remove.confirm.title", { model: name }),
      description: language.t("settings.models.remove.confirm.description"),
      confirmLabel: language.t("settings.models.remove.confirm.action"),
      destructive: true,
    })
    if (!ok) return
    const c = ctx()
    const dir = routeDir()
    if (!c) return
    const deleted = await reportedWrite(
      () =>
        c.sdk.client.v2.provider.removeModel({
          providerID: key.providerID,
          modelID: key.modelID,
          ...(dir ? { location: { directory: dir } } : {}),
        }),
      (error) =>
        showToast({
          variant: "error",
          title: language.t("settings.models.remove.toast.failed", { model: name }),
          description: error,
        }),
    )
    if (!deleted.ok) return
    models.remove(key)
  }

  const storedOrder = () => serverSync().data.config.model_order ?? []
  const displayedItems = () =>
    applyModelOrder(
      models
        .list()
        .filter((item) => item.lora === undefined)
        .sort(naturalModelSort),
      pendingOrder() ?? storedOrder(),
    )

  const list = useFilteredList<ModelItem>({
    items: (_filter) => displayedItems(),
    key: (x) => `${x.provider.id}:${x.id}`,
    filterKeys: ["provider.name", "name", "id"],
  })

  const effectiveDefault = createMemo(() => {
    const configured = serverSync().data.config.model
    const exact = configured ? models.list().find((item) => modelOrderRef(item) === configured) : undefined
    if (exact && models.enabled({ providerID: exact.provider.id, modelID: exact.id })) return configured

    let newest: ModelItem | undefined
    let newestAt = Number.NEGATIVE_INFINITY
    for (const item of models.list()) {
      if (!models.enabled({ providerID: item.provider.id, modelID: item.id })) continue
      const released = Timestamp.toEpochMillis(item.time.released) ?? Number.NEGATIVE_INFINITY
      if (released <= newestAt) continue
      newest = item
      newestAt = released
    }
    return newest ? modelOrderRef(newest) : undefined
  })

  const persistOrder = async (refs: string[]) => {
    if (savingOrder()) return
    setPendingOrder(refs)
    setSavingOrder(true)
    try {
      await serverSync().updateConfig({ model_order: refs }, { refetch: false })
      await serverSync().refetchConfig()
      setPendingOrder(undefined)
    } catch (error) {
      setPendingOrder(undefined)
      showToast({
        variant: "error",
        title: language.t("settings.models.order.failed"),
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setSavingOrder(false)
    }
  }

  const moveByKeyboard = (ref: string, direction: -1 | 1) => {
    if (savingOrder()) return
    const refs = list.flat().map(modelOrderRef)
    const at = refs.indexOf(ref)
    const target = at + direction
    if (at < 0 || target < 0 || target >= refs.length) return
    const next = moveModelOrder(refs, ref, refs[target]!)
    if (next) void persistOrder(next)
  }

  const onDragEnd = (event: DragEvent) => {
    if (savingOrder()) return
    const { draggable, droppable } = event
    if (!draggable || !droppable) return
    const next = moveModelOrder(list.flat().map(modelOrderRef), String(draggable.id), String(droppable.id))
    if (next) void persistOrder(next)
  }

  return (
    <>
      <div class="settings-v2-tab-header">
        <div class="models-app-toolbar flex items-center justify-between gap-3 flex-wrap">
          <div class="models-app-heading">
            <span class="models-app-emblem">
              <GoldGlyph name="models-generated" class="size-8" />
            </span>
            <div class="min-w-0">
              <h2 class="settings-v2-tab-title">{language.t("settings.models.title")}</h2>
              <span class="models-app-subtitle">{list.flat().length} configured</span>
            </div>
          </div>
          <div class="flex items-center gap-2 flex-wrap justify-end">
            {/* The whole-config Export/Import moved to Settings → General (owner 2026-07-22) —
                it is instance configuration, not a models tool. */}
            <ModelBundleIO />
            <ButtonV2 size="small" variant="neutral" onClick={openNewModel}>
              {language.t("settings.models.new.open")}
            </ButtonV2>
          </div>
        </div>
      </div>

      <div class="settings-v2-tab-body settings-v2-models">
        <Show
          when={!list.grouped.loading}
          fallback={
            <div class="settings-v2-models-status">
              {language.t("common.loading")}
              {language.t("common.loading.ellipsis")}
            </div>
          }
        >
          <Show
            when={list.flat().length > 0}
            fallback={
              <div class="models-app-empty">
                <GoldGlyph name="models-generated" class="size-16" />
                <h3>{language.t("settings.models.empty.title")}</h3>
                <p>{language.t("settings.models.empty.body")}</p>
                <ButtonV2 size="normal" variant="gold" onClick={openNewModel}>
                  {language.t("settings.models.new.open")}
                </ButtonV2>
              </div>
            }
          >
            <DragDropProvider onDragEnd={onDragEnd} collisionDetector={closestCenter}>
              <DragDropSensors />
              <SortableProvider ids={list.flat().map(modelOrderRef)}>
                <SettingsListV2>
                  <For each={list.flat()}>
                    {(item) => {
                      const key = { providerID: item.provider.id, modelID: item.id }
                      const ref = modelOrderRef(item)
                      const probeState = () => probes()[`${key.providerID}:${key.modelID}`]
                      const configuredModel = () =>
                        (
                          serverSync().data.config?.models as
                            | Record<string, { taxonomy?: string; prefixCache?: { enabled: boolean; ttlMinutes?: number } }>
                            | undefined
                        )?.[key.modelID]
                      const probeResult = () => {
                        const state = probeState()
                        return state && state !== "probing" ? state : undefined
                      }
                      return (
                        <SortableModelRow
                          item={item}
                          isDefault={effectiveDefault() === ref}
                          saving={savingOrder()}
                          dragLabel={language.t("settings.models.order.drag", { model: item.name })}
                          dragHint={language.t("settings.models.order.hint")}
                          defaultLabel={language.t("settings.models.default.badge")}
                          onKeyboardMove={(direction) => moveByKeyboard(ref, direction)}
                          live={() => liveLabel(item)}
                        >
                          <div class="settings-v2-models-row-actions">
                            <div class="settings-v2-models-row-controls">
                              <Show when={pipelineOf(ref)}>
                                {(pipeline) => (
                                  <ButtonV2
                                    size="small"
                                    variant="gold"
                                    data-action="settings-models-trainable"
                                    aria-label={language.t("settings.models.trainable.open", { name: item.name })}
                                    onClick={() => {
                                      const current = ctx()
                                      if (!current) return
                                      dialog.push(() => (
                                        <DialogPipeline ctx={current} model={ref} modelName={item.name} onChanged={() => void trainablesActions.refetch()} />
                                      ))
                                    }}
                                  >
                                    <span class={`mr-1.5 inline-block size-1.5 rounded-full ${healthDot(pipeline())}`} />
                                    {language.t("settings.models.trainable.badge")}
                                  </ButtonV2>
                                )}
                              </Show>
                              <ButtonV2
                                size="small"
                                variant="ghost-muted"
                                aria-label={language.t("settings.models.stats.open")}
                                onClick={() => {
                                  const cn = conn()
                                  if (!cn) return
                                  dialog.push(() => (
                                    <DialogModelStats
                                      http={cn.http}
                                      modelRef={ref}
                                      modelName={item.name}
                                      prefixCache={configuredModel()?.prefixCache ?? item.prefixCache}
                                    />
                                  ))
                                }}
                              >
                                {language.t("settings.models.stats.open")}
                              </ButtonV2>
                              <ButtonV2
                                size="small"
                                variant="ghost-muted"
                                aria-label={language.t("settings.models.config.open")}
                                onClick={() => props.onConfigure?.(key)}
                              >
                                {language.t("settings.models.config.open")}
                              </ButtonV2>
                              <Show when={item.lora === undefined}>
                                <ButtonV2
                                  size="small"
                                  variant="ghost-muted"
                                  aria-label={language.t("settings.models.clone.action")}
                                  onClick={() => void cloneModel(key, item.name)}
                                >
                                  {language.t("settings.models.clone.action")}
                                </ButtonV2>
                              </Show>
                              <ButtonV2
                                size="small"
                                variant="neutral"
                                disabled={probeState() === "probing"}
                                onClick={() => void probe(key)}
                              >
                                {probeState() === "probing"
                                  ? language.t("settings.models.probe.probing")
                                  : language.t("settings.models.probe.test")}
                              </ButtonV2>
                              <Switch
                                checked={models.enabled(key)}
                                onChange={(checked) => {
                                  void models
                                    .setEnabled(key, checked)
                                    .then(() =>
                                      showToast({
                                        variant: "success",
                                        icon: "circle-check",
                                        title: checked
                                          ? language.t("settings.models.enable.toast.on", { model: item.name })
                                          : language.t("settings.models.enable.toast.off", { model: item.name }),
                                      }),
                                    )
                                    .catch((error: unknown) =>
                                      showToast({
                                        variant: "error",
                                        title: language.t("settings.models.enable.toast.failed", {
                                          model: item.name,
                                          error: error instanceof Error ? error.message : String(error),
                                        }),
                                      }),
                                    )
                                }}
                                hideLabel
                              >
                                {item.name}
                              </Switch>
                              <IconButtonV2
                                size="small"
                                variant="ghost-muted"
                                aria-label={language.t("settings.models.remove.confirm.action")}
                                icon={<Icon name="trash" size="normal" />}
                                onClick={() => void removeModel(key, item.name)}
                              />
                            </div>
                            <Show when={probeResult()}>
                              {(result) => (
                                <span
                                  class="settings-v2-models-probe-result"
                                  data-status={result().status}
                                  title={result().detail ?? ""}
                                >
                                  {probeLabel(result(), language.t)}
                                </span>
                              )}
                            </Show>
                          </div>
                        </SortableModelRow>
                      )
                    }}
                  </For>
                </SettingsListV2>
              </SortableProvider>
            </DragDropProvider>
          </Show>
        </Show>
      </div>
    </>
  )
}
