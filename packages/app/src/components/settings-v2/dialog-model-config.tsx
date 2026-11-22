import type { ConfigV2ModelEntry as ModelConfig, ProviderApi } from "@novaclaw/sdk/v2/client"
import { Component, For, type JSX, Show, createEffect, createMemo, createSignal } from "solid-js"
import { createMediaQuery } from "@solid-primitives/media"
import { Tabs as KobalteTabs } from "@kobalte/core/tabs"
import { createStore } from "solid-js/store"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { IconButtonV2 } from "@novaclaw/ui/v2/icon-button-v2"
import { Icon } from "@novaclaw/ui/v2/icon"
import { endpointCredentialPatch } from "./endpoint-credentials"
import { endpointKey } from "@novaclaw/schema/endpoint"
import { DEFAULT_MIN_RUN_MS } from "@novaclaw/schema/scheduler"
import { SelectV2 } from "@novaclaw/ui/v2/select-v2"
import { Switch } from "@novaclaw/ui/v2/switch-v2"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { TextareaV2 } from "@novaclaw/ui/v2/textarea-v2"
import { useLanguage } from "@/context/language"
import type { Translator } from "@/context/language"
import { useServerSync } from "@/context/server-sync"
import { endpointPeerClaims, holderOfName } from "@/utils/model-names"
import { showToast } from "@/utils/toast"
import type { ProbeResult } from "@/utils/fs-api"
import { EndpointURL } from "@novaclaw/core/config/endpoint-url"
import { SettingsListV2 } from "./parts/list"
import { PresetFieldV2 } from "./parts/preset-field"
import { SAMPLING, type FieldKey, numFromText as num } from "./parts/preset-value"
import { SettingsRowV2 } from "./parts/row"
import { SettingsExplainV2 } from "./explain"
import { DEFAULT_TAXONOMY, TAXONOMIES, type Taxonomy, taxonomyLabel } from "../model-taxonomy"

const MODALITIES = ["text", "image", "audio"] as const
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

const API_CHANNELS = ["@ai-sdk/openai-compatible", "@ai-sdk/openai", "@ai-sdk/anthropic"] as const
type ApiChannel = (typeof API_CHANNELS)[number]
const INHERIT_CHANNEL = "inherit"
type ApiType = ApiChannel | typeof INHERIT_CHANNEL
const API_TYPES: readonly ApiType[] = [INHERIT_CHANNEL, ...API_CHANNELS]

const apiTypeLabel = (t: Translator, value: ApiType): string =>
  value === INHERIT_CHANNEL
    ? t("settings.models.config.apiType.inherit")
    : value === "@ai-sdk/openai"
      ? t("settings.models.config.apiType.openai")
      : value === "@ai-sdk/anthropic"
        ? t("settings.models.config.apiType.anthropic")
        : t("settings.models.config.apiType.openaiCompatible")

type DeviceConfig = {
  readonly endpoints: readonly string[]
  readonly concurrency?: number
  readonly minRunMs?: number
  readonly prefillTimeoutMs?: number
  readonly locality?: "local" | "lan" | "remote"
}

type ExtendedModelConfig = ModelConfig & {
  prefixCache?: { enabled: boolean; ttlMinutes?: number }
}

const endpointOrigin = (url: string): string | undefined => {
  try {
    return new URL(url).origin.toLowerCase()
  } catch {
    return undefined
  }
}

export const deviceForEndpoint = (devices: Readonly<Record<string, DeviceConfig>>, url: string) => {
  const wanted = endpointOrigin(url)
  if (wanted === undefined) return undefined
  for (const id of Object.keys(devices).sort()) {
    const device = devices[id]!
    if (device.endpoints.some((endpoint) => endpointOrigin(endpoint) === wanted)) return { id, device }
  }
  return undefined
}

type WithRequestBody = Pick<ModelConfig, "request">
const bodyBudget = (m: unknown): unknown => (m as WithRequestBody | undefined)?.request?.body?.thinkingBudget

const providerChannelPackage = (api: unknown): string | undefined =>
  typeof api === "object" &&
  api !== null &&
  (api as { type?: unknown }).type === "aisdk" &&
  typeof (api as { package?: unknown }).package === "string"
    ? ((api as { package: string }).package)
    : undefined

const storedApiUrl = (m: unknown): string | undefined => {
  const api = (m as { api?: unknown } | undefined)?.api
  if (typeof api !== "object" || api === null) return undefined
  const url = (api as { url?: unknown }).url
  return typeof url === "string" ? url : undefined
}

const storedChannelPackage = (m: unknown): string | undefined => {
  const api = (m as { api?: unknown } | undefined)?.api
  if (typeof api !== "object" || api === null) return undefined
  const found = (api as { package?: unknown }).package
  return typeof found === "string" ? found : undefined
}

const storedBodyApiKey = (m: unknown): string => {
  const body = (m as { request?: { body?: Record<string, unknown> } } | undefined)?.request?.body
  return typeof body?.["apiKey"] === "string" ? (body["apiKey"] as string) : ""
}

const bodyEffort = (m: unknown): unknown => (m as WithRequestBody | undefined)?.request?.body?.reasoning_effort

const THINKING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const

export const ModelConfigScreen: Component<{
  providerID: string
  modelID: string
  modelName: string
  apiModelID: string
  providerApi?: ProviderApi
  defaults?: Pick<ModelConfig, "capabilities">
  probe?: (input: { baseURL: string; apiKey?: string }) => Promise<ProbeResult | undefined>
  onDismiss: () => void
}> = (props) => {
  const language = useLanguage()
  const serverSync = useServerSync()
  const [saving, setSaving] = createSignal(false)

  const savedModel = (): ExtendedModelConfig =>
    (serverSync().data.config?.models?.[props.modelID] ?? {}) as ExtendedModelConfig

  const init = savedModel()

  const initialDevices =
    (serverSync().data.config as { devices?: Record<string, DeviceConfig> } | undefined)?.devices ?? {}
  const storedEffectiveUrl = init.url ?? storedApiUrl(init) ?? props.providerApi?.url ?? ""
  const initialDevice = deviceForEndpoint(initialDevices, storedEffectiveUrl)
  const initialOwn = initialDevices[`${props.providerID}/${props.modelID}`]
  const inheritedConcurrency = initialOwn?.concurrency ?? initialDevice?.device.concurrency
  const inheritedMinRunMs = initialOwn?.minRunMs ?? initialDevice?.device.minRunMs ?? DEFAULT_MIN_RUN_MS
  const inheritedPrefillTimeoutMs = initialOwn?.prefillTimeoutMs ?? initialDevice?.device.prefillTimeoutMs

  const d = props.defaults ?? {}
  const nstr = (v: unknown) => (typeof v === "number" ? String(v) : "")
  const optNum = (k: string) => nstr(init.request?.body?.[k])
  const inMod = init.capabilities?.input ?? d.capabilities?.input ?? ["text"]
  const outMod = init.capabilities?.output ?? d.capabilities?.output ?? ["text"]

  const storedEndpointKey = (url: string): string => {
    const credentials = (serverSync().data.config as { endpoint_credentials?: Record<string, string> } | undefined)
      ?.endpoint_credentials
    const key = endpointKey(url)
    return (key === undefined ? undefined : credentials?.[key]) ?? ""
  }
  const storedKeyUrl = (): string => init.url ?? storedApiUrl(init) ?? props.providerApi?.url ?? ""
  const [revealKey, setRevealKey] = createSignal(false)

  const [form, setForm] = createStore({
    apiPath: init.url ?? storedApiUrl(init) ?? props.providerApi?.url ?? "",
    apiKey: storedEndpointKey(storedKeyUrl()) || storedBodyApiKey(init),
    modelID: init.api?.id ?? props.apiModelID,
    modelName: init.name ?? props.modelName,
    apiType: ((): ApiType => {
      const api = init.api
      if (api === undefined || !("type" in api) || api.type !== "aisdk") return INHERIT_CHANNEL
      if (!(API_CHANNELS as readonly string[]).includes(api.package)) return INHERIT_CHANNEL
      return api.package === providerChannelPackage(props.providerApi)
        ? INHERIT_CHANNEL
        : (api.package as ApiChannel)
    })(),
    temperature: optNum("temperature"),
    top_p: optNum("top_p"),
    top_k: optNum("top_k"),
    min_p: optNum("min_p"),
    repetition_penalty: optNum("repetition_penalty"),
    presence_penalty: optNum("presence_penalty"),
    frequency_penalty: optNum("frequency_penalty"),
    context: nstr(init.limit?.context),
    maxTokens: nstr(init.limit?.output),
    images: nstr(init.limit?.images),
    thinkingBudget: nstr(bodyBudget(init)),
    thinkingEffort: ((): string => {
      const value = bodyEffort(init)
      return typeof value === "string" && (THINKING_EFFORTS as readonly string[]).includes(value) ? value : ""
    })(),
    namedSpeakers:
      (init as { request?: { body?: Record<string, unknown> } } | undefined)?.request?.body?.["namedSpeakers"] === true,
    deviceConcurrency: initialOwn?.concurrency === undefined ? "" : String(initialOwn.concurrency),
    minRunSeconds: initialOwn?.minRunMs === undefined ? "" : String(Math.round(initialOwn.minRunMs / 1000)),
    prefillTimeoutSeconds:
      initialOwn?.prefillTimeoutMs === undefined ? "" : String(Math.round(initialOwn.prefillTimeoutMs / 1000)),
    taxonomy: (init.taxonomy ?? "usual") as Taxonomy,
    prefixCacheEnabled: init.prefixCache?.enabled ?? false,
    prefixCacheTtlMinutes: nstr(init.prefixCache?.ttlMinutes),
    tool_call: init.capabilities?.tools ?? d.capabilities?.tools ?? true,
    inText: inMod.includes("text"),
    inImage: inMod.includes("image"),
    inAudio: inMod.includes("audio"),
    outText: outMod.includes("text"),
    outImage: outMod.includes("image"),
    outAudio: outMod.includes("audio"),
  })

  type ConfigTab = "identity" | "sampling" | "capabilities" | "scheduler"
  const [tab, setTab] = createSignal<ConfigTab>("identity")
  const desktopSettings = createMediaQuery("(min-width: 768px)")
  let tabList: HTMLElement | undefined

  createEffect(() => {
    tab()
    if (desktopSettings() || !tabList) return
    const selected = tabList.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
    if (!selected) return
    const listBounds = tabList.getBoundingClientRect()
    const selectedBounds = selected.getBoundingClientRect()
    const left = selectedBounds.left - listBounds.left + tabList.scrollLeft
    const right = selectedBounds.right - listBounds.left + tabList.scrollLeft
    if (left < tabList.scrollLeft) tabList.scrollTo({ left, behavior: "smooth" })
    else if (right > tabList.scrollLeft + tabList.clientWidth) {
      tabList.scrollTo({ left: right - tabList.clientWidth, behavior: "smooth" })
    }
  })
  const tabs = createMemo(() => [
    { id: "identity" as const, label: language.t("settings.models.config.tab.identity"), icon: "user" as const },
    { id: "sampling" as const, label: language.t("settings.models.config.tab.sampling"), icon: "sliders" as const },
    { id: "capabilities" as const, label: language.t("settings.models.config.tab.capabilities"), icon: "cpu" as const },
    { id: "scheduler" as const, label: language.t("settings.models.config.tab.scheduler"), icon: "share" as const },
  ])

  const endpointPeers = createMemo(() =>
    endpointPeerClaims({
      models: (serverSync().data.config as { models?: Record<string, never> } | undefined)?.models as
        | Record<string, { url?: unknown; api?: { url?: unknown }; name?: unknown }>
        | undefined,
      devices: (serverSync().data.config as { devices?: Record<string, never> } | undefined)?.devices as
        | Record<string, { endpoints?: readonly string[]; concurrency?: unknown }>
        | undefined,
      self: { modelID: props.modelID },
      url: init.url ?? storedApiUrl(init) ?? props.providerApi?.url ?? "",
    }).map((peer) => {
      const slots =
        peer.slots === undefined
          ? language.t("settings.models.config.defaultPlaceholder")
          : `${peer.slots} slot${peer.slots === 1 ? "" : "s"}`
      return `${peer.name} · ${slots}`
    }),
  )

  const currentDefault = () => serverSync().data.config.model
  const defaultRef = () => `${props.providerID}/${props.modelID}`
  const isDefault = () => currentDefault() === defaultRef()

  const makeDefault = async () => {
    try {
      await serverSync().updateConfig({ model: defaultRef() } as never)
      await serverSync().refetchProviders()
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.models.config.toast.defaultSet", {
          model: form.modelName.trim() || props.modelName,
        }),
      })
    } catch (error) {
      showToast({
        variant: "error",
        title: language.t("settings.models.config.toast.defaultFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      })
    }
  }

  const persist = async () => {
    const wantedName = form.modelName.trim() || props.modelName
    const holder = holderOfName(
      (serverSync().data.config as { models?: Record<string, unknown> } | undefined)?.models as
        | Record<string, { name?: unknown }>
        | undefined,
      { modelID: props.modelID },
      wantedName,
    )
    if (holder !== undefined) {
      showToast({
        variant: "error",
        title: language.t("settings.models.config.duplicateName", {
          model: wantedName,
          where: holder.modelID,
        }),
      })
      return
    }
    const limit: { context?: number; output?: number; images?: number } = {}
    if (num(form.context) !== undefined) limit.context = num(form.context)
    if (num(form.maxTokens) !== undefined) limit.output = num(form.maxTokens)
    if (num(form.images) !== undefined) limit.images = num(form.images)
    const input = MODALITIES.filter((m) => form[`in${cap(m)}` as "inText" | "inImage" | "inAudio"])
    const output = MODALITIES.filter((m) => form[`out${cap(m)}` as "outText" | "outImage" | "outAudio"])

    const saved = savedModel()
    const savedRequest = saved.request
    const body: Record<string, unknown> = { ...(savedRequest?.body ?? {}) }
    for (const key of SAMPLING) {
      const value = num(form[key])
      if (value !== undefined) body[key] = value
      else delete body[key]
    }
    const tb = num(form.thinkingBudget)
    if (tb !== undefined) body.thinkingBudget = tb
    else delete body.thinkingBudget
    if (form.thinkingEffort) body.reasoning_effort = form.thinkingEffort
    else delete body.reasoning_effort
    if (form.namedSpeakers || body.namedSpeakers !== undefined) body.namedSpeakers = form.namedSpeakers

    const {
      retry: _retiredRetry,
      tier: _retiredSizeTier,
      benchmark: _retiredBenchmark,
      url: _storedUrl,
      ...savedWithoutRetry
    } = saved as ExtendedModelConfig & { tier?: unknown; benchmark?: unknown }
    const prefixCacheTtlMinutes = num(form.prefixCacheTtlMinutes)
    if (prefixCacheTtlMinutes !== undefined && prefixCacheTtlMinutes <= 0) {
      showToast({ variant: "error", title: language.t("settings.models.config.prefixCache.ttl.invalid") })
      return
    }
    const normalizeAddress = async (raw: string, stored: string, key: string): Promise<string> => {
      let out = raw.trim()
      if (props.probe && out && out !== stored) {
        const probed = await props
          .probe({ baseURL: out, ...(key ? { apiKey: key } : {}) })
          .catch(() => undefined)
        const proven = probed && (probed.status === "ok" || probed.status === "auth") ? probed.baseURL : undefined
        out = proven ?? EndpointURL.stripped(out) ?? out
      }
      return out
    }
    const storedURL = props.providerApi?.url ?? ""
    const apiPath = await normalizeAddress(form.apiPath.trim(), storedURL, form.apiKey.trim())
    const providerPackage = providerChannelPackage(props.providerApi)
    const model: ExtendedModelConfig = {
      ...savedWithoutRetry,
      name: form.modelName.trim() || props.modelName,
      ...(apiPath === "" ? {} : { url: apiPath }),
      api: ((): NonNullable<ModelConfig["api"]> => {
        const wireID = form.modelID.trim() || props.apiModelID
        const priorSettings =
          saved.api !== undefined &&
          "settings" in saved.api &&
          typeof (saved.api as { settings?: unknown }).settings === "object" &&
          (saved.api as { settings?: unknown }).settings !== null
            ? ((saved.api as { settings: Record<string, unknown> }).settings)
            : undefined
        const withSettings = (base: { id: string; type: "aisdk"; package: string; url?: string }) =>
          priorSettings === undefined ? base : { ...base, settings: priorSettings }
        if (apiPath === "") {
          return form.apiType === INHERIT_CHANNEL
            ? { id: wireID }
            : withSettings({ id: wireID, type: "aisdk" as const, package: form.apiType })
        }
        return withSettings({
          id: wireID,
          type: "aisdk" as const,
          package:
            form.apiType === INHERIT_CHANNEL ? (providerPackage ?? "@ai-sdk/openai-compatible") : form.apiType,
          url: apiPath,
        })
      })(),
      limit,
      capabilities: { tools: form.tool_call, input, output },
      request: { ...(savedRequest ?? {}), body },
      taxonomy: form.taxonomy,
      prefixCache: {
        enabled: form.prefixCacheEnabled,
        ...(prefixCacheTtlMinutes === undefined ? {} : { ttlMinutes: prefixCacheTtlMinutes }),
      },
    }
    const endpointCredentials = endpointCredentialPatch({ url: apiPath || undefined, next: form.apiKey })
    const devices = (serverSync().data.config as { devices?: Record<string, DeviceConfig> } | undefined)?.devices ?? {}
    const bound = deviceForEndpoint(devices, init.url ?? storedApiUrl(init) ?? props.providerApi?.url ?? "")
    const ownKey = `${props.providerID}/${props.modelID}`
    const own = devices[ownKey]
    const concurrency = num(form.deviceConcurrency)
    const minRunSeconds = num(form.minRunSeconds)
    const minRunMs = minRunSeconds === undefined ? undefined : Math.max(0, Math.round(minRunSeconds * 1000))
    const prefillTimeoutSeconds = num(form.prefillTimeoutSeconds)
    const prefillTimeoutMs =
      prefillTimeoutSeconds === undefined
        ? undefined
        : Math.min(1_800_000, Math.max(10_000, Math.round(prefillTimeoutSeconds * 1000)))
    const deviceID = bound?.id
    const endpoint = endpointOrigin(apiPath)
    const previousEndpoint = endpointOrigin(init.url ?? storedApiUrl(init) ?? props.providerApi?.url ?? "")
    const devicePatch =
      deviceID === undefined
        ? undefined
        : {
            [deviceID]: {
              ...(bound?.device ?? {}),
              endpoints:
                endpoint === undefined
                  ? (bound?.device.endpoints ?? [])
                  : bound === undefined
                    ? [endpoint]
                    : [
                        ...new Set(
                          bound.device.endpoints.map((item) =>
                            previousEndpoint !== undefined && endpointOrigin(item) === previousEndpoint
                              ? endpoint
                              : item,
                          ),
                        ),
                      ],
            },
          }
    const ownSet = {
      ...(concurrency === undefined ? {} : { concurrency: Math.max(1, Math.floor(concurrency)) }),
      ...(minRunMs === undefined ? {} : { minRunMs }),
      ...(prefillTimeoutMs === undefined ? {} : { prefillTimeoutMs }),
    }
    const ownPatch =
      concurrency === undefined && minRunMs === undefined && prefillTimeoutMs === undefined
        ? undefined
        : { [ownKey]: { ...(own ?? {}), endpoints: own?.endpoints ?? [], ...ownSet } }
    const devicePatches = { ...(devicePatch ?? {}), ...(ownPatch ?? {}) }
    const patch = {
      models: { [props.modelID]: model },
      ...(endpointCredentials === undefined ? {} : { endpoint_credentials: endpointCredentials }),
      ...(Object.keys(devicePatches).length === 0 ? {} : { devices: devicePatches }),
    }
    try {
      await serverSync().updateConfig(patch as never)
      const base = ["models", props.modelID]
      await serverSync().removeConfig([
        [...base, "request", "body", "apiKey"],
        [...base, "retry"],
        [...base, "tier"],
        [...base, "benchmark"],
        ...(apiPath === "" && form.apiType === INHERIT_CHANNEL
          ? [
              [...base, "api", "type"],
              [...base, "api", "package"],
            ]
          : []),
        ...(prefixCacheTtlMinutes === undefined ? [[...base, "prefixCache", "ttlMinutes"]] : []),
        ...(apiPath === "" ? [[...base, "url"]] : []),
        ...(own === undefined
          ? []
          : own.concurrency === undefined &&
              own.locality === undefined &&
              minRunMs === undefined &&
              prefillTimeoutMs === undefined
            ? [["devices", ownKey]]
            : [
                ...(concurrency === undefined && own.concurrency !== undefined
                  ? [["devices", ownKey, "concurrency"]]
                  : []),
                ...(minRunMs === undefined && own.minRunMs !== undefined
                  ? [["devices", ownKey, "minRunMs"]]
                  : []),
                ...(prefillTimeoutMs === undefined && own.prefillTimeoutMs !== undefined
                  ? [["devices", ownKey, "prefillTimeoutMs"]]
                  : []),
              ]),
        ...[...SAMPLING, "thinkingBudget", "reasoning_effort", "apiKey"]
          .filter((key) => body[key] === undefined)
          .map((key) => [...base, "request", "body", key]),
        ...(["context", "output", "images"] as const)
          .filter((key) => limit[key] === undefined)
          .map((key) => [...base, "limit", key]),
      ])
      showToast({ variant: "success", icon: "circle-check", title: language.t("settings.models.config.toast.saved") })
      props.onDismiss()
    } catch (error) {
      showToast({
        title: language.t("settings.models.config.toast.failed"),
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const save = async () => {
    if (saving()) return
    setSaving(true)
    try {
      await persist()
    } finally {
      setSaving(false)
    }
  }

  const paramRow = (field: FieldKey, more?: JSX.Element) => (
    <SettingsRowV2
      title={language.t(`settings.models.config.${field}.name`)}
      info={
        <>
          {language.t(`settings.models.config.${field}.desc`)}
          {more}
        </>
      }
    >
      <PresetFieldV2
        field={field}
        value={() => form[field]}
        onValue={(next) => setForm(field, next)}
        ariaLabel={language.t(`settings.models.config.${field}.name`)}
      />
    </SettingsRowV2>
  )

  const modalityRow = (dir: "in" | "out") => (
    <SettingsRowV2
      title={language.t(`settings.models.config.modalities.${dir}.name`)}
      info={language.t(`settings.models.config.modalities.${dir}.desc`)}
    >
      <div class="flex gap-1.5 flex-wrap justify-end">
        <For each={MODALITIES}>
          {(m) => {
            const field = `${dir}${cap(m)}` as keyof typeof form
            return (
              <button
                type="button"
                class="rounded-full px-3 py-1 text-[12px] font-medium ring-1 transition-colors"
                classList={{
                  "ring-v2-text-text-accent bg-v2-background-bg-layer-02 text-v2-text-text-base": !!form[field],
                  "ring-v2-border-border-base text-v2-text-text-muted hover:bg-v2-background-bg-layer-01": !form[field],
                }}
                aria-pressed={!!form[field]}
                onClick={() => setForm(field as never, !form[field] as never)}
              >
                {language.t(`settings.models.config.modality.${m}`)}
              </button>
            )
          }}
        </For>
      </div>
    </SettingsRowV2>
  )

  return (
    <div
      data-component="model-settings"
      class="model-config-app flex h-full w-full min-w-0 max-w-full flex-col overflow-hidden bg-v2-background-bg-base text-v2-text-text-base"
    >
      {/* The officer-settings header shape: BACK (this is a place you came from the list), the model's
          identity, then Close. */}
      <div class="model-config-header flex min-w-0 items-center gap-3 border-b border-v2-border-border-base px-3 py-3 sm:px-4">
        <button
          type="button"
          data-action="model-config-back"
          class="-ml-1 flex size-7 shrink-0 items-center justify-center rounded-md text-v2-text-text-muted hover:bg-v2-background-bg-layer-02"
          aria-label={language.t("agentConfig.back")}
          title={language.t("agentConfig.back")}
          onClick={() => props.onDismiss()}
        >
          <Icon name="chevron-left" size="normal" />
        </button>
        <span class="model-config-emblem">
          <Icon name="cpu" size="large" />
        </span>
        <span class="min-w-0 flex-1">
          <span class="block truncate text-sm font-semibold">{props.modelName}</span>
          <span class="block truncate text-xs text-v2-text-text-muted">
            {props.providerApi?.url ?? props.providerID}
          </span>
        </span>
        <button
          type="button"
          class="shrink-0 text-xs text-v2-text-text-muted hover:underline"
          onClick={() => props.onDismiss()}
        >
          {language.t("common.close")}
        </button>
      </div>

      <KobalteTabs
        value={tab()}
        onChange={(value) => setTab(value as ConfigTab)}
        orientation={desktopSettings() ? "vertical" : "horizontal"}
        class="min-h-0 min-w-0 flex flex-1 flex-col overflow-hidden md:flex-row"
      >
        {/* Same responsive tab rail as the officer's settings screen (`OfficerSettingsScreen`): a
              scrollable strip on phones, a sidebar from `md` up. Configure used to be one long scroll
              with identity, sampling, limits and capabilities interleaved, which is what the owner
              called disorganized. */}
        <KobalteTabs.List
          as="nav"
          ref={(element: HTMLElement) => {
            tabList = element
          }}
          onWheel={(event: WheelEvent & { currentTarget: HTMLElement }) => {
            const list = event.currentTarget
            if (
              desktopSettings() ||
              list.scrollWidth <= list.clientWidth ||
              Math.abs(event.deltaY) <= Math.abs(event.deltaX)
            )
              return
            list.scrollLeft += event.deltaY
            event.preventDefault()
          }}
          class="model-config-nav flex min-w-0 shrink-0 gap-1 overflow-x-auto border-b border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-0.5 md:w-48 md:flex-col md:overflow-y-auto md:border-b-0 md:border-r md:px-3 md:py-4"
          aria-label={language.t("settings.models.config.title", { model: props.modelName })}
        >
          <For each={tabs()}>
            {(item) => (
              <KobalteTabs.Trigger
                type="button"
                value={item.id}
                class={`model-config-tab flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-3 text-left text-[13px] transition-colors md:min-h-10 ${
                  tab() === item.id
                    ? "bg-v2-background-bg-layer-03 font-medium text-v2-text-text-base shadow-sm"
                    : "text-v2-text-text-muted hover:bg-v2-background-bg-layer-02 hover:text-v2-text-text-base"
                }`}
              >
                <Icon name={item.icon} class="hidden size-4 shrink-0 sm:block" />
                <span>{item.label}</span>
              </KobalteTabs.Trigger>
            )}
          </For>
        </KobalteTabs.List>
        {/* Every panel stays MOUNTED and inactive ones are hidden by CSS — the same
              `data-active-tab`/`data-settings-tab` contract the officer settings screen uses, so a
              control is in the DOM (and a render harness can reach it) regardless of the open tab. */}
        <KobalteTabs.Content
          value={tab()}
          class="model-settings-panels model-config-dialog-scroll min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-1 py-2 md:px-4"
          data-active-tab={tab()}
        >
          <div class="flex flex-col gap-4">
            <div data-settings-tab="identity">
              <SettingsListV2>
                <SettingsRowV2
                  title={language.t("settings.models.config.apiPath.name")}
                  info={
                    <>
                      {language.t("settings.models.config.apiPath.desc")}{" "}
                      {language.t("settings.models.config.apiPath.desc.more")}
                    </>
                  }
                >
                  <TextInputV2
                    class="w-64 max-w-full"
                    value={form.apiPath}
                    onInput={(event) => setForm("apiPath", event.currentTarget.value)}
                    spellcheck={false}
                    autocorrect="off"
                    autocomplete="off"
                    autocapitalize="off"
                    aria-label={language.t("settings.models.config.apiPath.name")}
                  />
                </SettingsRowV2>
                <SettingsRowV2
                  title={language.t("settings.models.config.apiKey.name")}
                  info={
                    <>
                      {language.t("settings.models.config.apiKey.desc")}{" "}
                      {language.t("settings.models.config.apiKey.desc.more")}
                    </>
                  }
                >
                  <div class="flex w-full min-w-0 items-center gap-2">
                    <TextInputV2
                      class="min-w-0 flex-1"
                      type={revealKey() ? "text" : "password"}
                      value={form.apiKey}
                      onInput={(event) => setForm("apiKey", event.currentTarget.value)}
                      spellcheck={false}
                      autocorrect="off"
                      autocomplete="off"
                      autocapitalize="off"
                      aria-label={language.t("settings.models.config.apiKey.name")}
                      placeholder={
                        language.t(
                          storedEndpointKey(init.url ?? storedApiUrl(init) ?? props.providerApi?.url ?? "")
                            ? "settings.models.config.apiKey.held"
                            : "settings.models.config.defaultPlaceholder",
                        )
                      }
                    />
                    {/* Masked by DEFAULT and revealed on request: the ask was to see it, and a secret
                    that is legible to anyone glancing at a shared screen is a different promise.
                    An eye rather than a word — the control sits beside the field it acts on, so its
                    meaning is positional, and a text button made the row wrap on narrow dialogs. */}
                    <IconButtonV2
                      variant="ghost-muted"
                      size="small"
                      onClick={() => setRevealKey(!revealKey())}
                      icon={<Icon name={revealKey() ? "eye-off" : "eye"} size="normal" />}
                      aria-label={language.t(
                        revealKey() ? "settings.models.config.apiKey.hide" : "settings.models.config.apiKey.reveal",
                      )}
                    />
                  </div>
                </SettingsRowV2>
                <SettingsRowV2
                  title={language.t("settings.models.config.modelID.name")}
                  info={language.t("settings.models.config.modelID.desc")}
                >
                  <TextInputV2
                    class="w-64 max-w-full"
                    value={form.modelID}
                    onInput={(event) => setForm("modelID", event.currentTarget.value)}
                    spellcheck={false}
                    autocorrect="off"
                    autocomplete="off"
                    autocapitalize="off"
                    aria-label={language.t("settings.models.config.modelID.name")}
                  />
                </SettingsRowV2>
                <SettingsRowV2
                  title={language.t("settings.models.config.modelName.name")}
                  info={language.t("settings.models.config.modelName.desc")}
                >
                  <TextInputV2
                    class="w-64 max-w-full"
                    value={form.modelName}
                    onInput={(event) => setForm("modelName", event.currentTarget.value)}
                    aria-label={language.t("settings.models.config.modelName.name")}
                  />
                </SettingsRowV2>
                {/* Which protocol Nova speaks to THIS model. The provider owns the default; a model
                override exists because one gateway can serve different models on different wires. */}
                <SettingsRowV2
                  title={language.t("settings.models.config.apiType.name")}
                  info={
                    <>
                      {language.t("settings.models.config.apiType.desc")}{" "}
                      {language.t("settings.models.config.apiType.desc.more")}
                    </>
                  }
                >
                  <SelectV2
                    data-action="settings-model-api-type"
                    options={API_TYPES}
                    current={form.apiType}
                    value={(option) => option}
                    label={(option) => apiTypeLabel(language.t, option)}
                    onSelect={(option) => setForm("apiType", (option ?? INHERIT_CHANNEL) as ApiType)}
                  />
                </SettingsRowV2>
                {/* 🔴 The rating, and the ONLY one: the retired Terminal-Bench percentage sat here. A
                normal user has no way to know a benchmark number (AGENTS.md principle 12), and the
                classes are the one vocabulary the harness and the person share. Defaults to Usual —
                an unrated model already reads as Usual (`ModelTaxonomy.of`), so the picker says what
                is in force rather than showing an empty control. */}
                <SettingsRowV2
                  title={language.t("settings.models.config.taxonomy.name")}
                  info={
                    <>
                      {language.t("settings.models.config.taxonomy.desc")}{" "}
                      {language.t("settings.models.config.taxonomy.desc.more")}
                    </>
                  }
                >
                  <SelectV2
                    data-action="settings-model-taxonomy"
                    options={TAXONOMIES}
                    current={form.taxonomy}
                    value={(option) => option}
                    label={(option) => taxonomyLabel(language.t, option)}
                    onSelect={(option) => setForm("taxonomy", (option ?? DEFAULT_TAXONOMY) as Taxonomy)}
                  />
                </SettingsRowV2>
              </SettingsListV2>
            </div>

            <div data-settings-tab="sampling">
              <SettingsListV2>
                <For each={SAMPLING}>{(k) => paramRow(k)}</For>
              </SettingsListV2>
            </div>

            <div data-settings-tab="capabilities">
              <SettingsListV2>
                <SettingsRowV2
                  title={language.t("settings.models.config.tool_call.name")}
                  info={language.t("settings.models.config.tool_call.desc")}
                >
                  <Switch checked={form.tool_call} onChange={(v) => setForm("tool_call", v)} />
                </SettingsRowV2>
                <SettingsRowV2
                  title={language.t("settings.models.config.prefixCache.name")}
                  info={language.t("settings.models.config.prefixCache.desc")}
                >
                  <Switch
                    checked={form.prefixCacheEnabled}
                    onChange={(value) => setForm("prefixCacheEnabled", value)}
                  />
                </SettingsRowV2>
                <Show when={form.prefixCacheEnabled}>
                  <SettingsRowV2
                    title={language.t("settings.models.config.prefixCache.ttl.name")}
                    info={language.t("settings.models.config.prefixCache.ttl.desc")}
                  >
                    <TextInputV2
                      class="w-24 max-w-full"
                      value={form.prefixCacheTtlMinutes}
                      onInput={(event) => setForm("prefixCacheTtlMinutes", event.currentTarget.value)}
                      inputmode="decimal"
                      placeholder="5"
                      aria-label={language.t("settings.models.config.prefixCache.ttl.name")}
                    />
                  </SettingsRowV2>
                </Show>
                {modalityRow("in")}
                {modalityRow("out")}
                {paramRow("context")}
                {paramRow("maxTokens")}
                {/* Only for a model that declares image input — a picture cap on a text-only model is a
                row the reader has to read and then dismiss. */}
                <Show when={form.inImage}>{paramRow("images")}</Show>
                {paramRow("thinkingBudget", <> {language.t("settings.models.config.thinkingBudget.desc.more")}</>)}
                {/* Endpoint support varies; the row explains the server-owned effort parameter. */}
                <SettingsRowV2
                  title={language.t("settings.models.config.thinkingEffort.name")}
                  info={
                    <>
                      {language.t("settings.models.config.thinkingEffort.desc")}{" "}
                      {language.t("settings.models.config.thinkingEffort.desc.more")}
                    </>
                  }
                >
                  <SelectV2
                    appearance="inline"
                    data-action="settings-model-thinking-effort"
                    options={["", ...THINKING_EFFORTS]}
                    current={form.thinkingEffort}
                    placement="bottom-end"
                    gutter={6}
                    value={(option) => option}
                    label={(option) =>
                      option === ""
                        ? language.t("settings.models.config.thinkingEffort.unset")
                        : language.t(`settings.models.config.thinkingEffort.value.${option}` as never)
                    }
                    onSelect={(option) => setForm("thinkingEffort", option ?? "")}
                  />
                </SettingsRowV2>
                <SettingsRowV2
                  title={language.t("settings.models.config.namedSpeakers.name")}
                  info={
                    <>
                      {language.t("settings.models.config.namedSpeakers.desc")}{" "}
                      {language.t("settings.models.config.namedSpeakers.desc.more")}
                    </>
                  }
                >
                  <Switch
                    data-action="settings-model-named-speakers"
                    checked={form.namedSpeakers}
                    onChange={(checked) => setForm("namedSpeakers", checked)}
                  />
                </SettingsRowV2>
              </SettingsListV2>
            </div>

            <div data-settings-tab="scheduler">
              <SettingsListV2>
                <SettingsRowV2
                  title={language.t("settings.models.config.deviceConcurrency.name")}
                  info={language.t("settings.models.config.deviceConcurrency.desc")}
                >
                  <TextInputV2
                    class="w-24 max-w-full"
                    value={form.deviceConcurrency}
                    onInput={(event) => setForm("deviceConcurrency", event.currentTarget.value)}
                    inputmode="numeric"
                    aria-label={language.t("settings.models.config.deviceConcurrency.name")}
                    placeholder={
                      inheritedConcurrency === undefined
                        ? language.t("settings.models.config.defaultPlaceholder")
                        : String(inheritedConcurrency)
                    }
                  />
                </SettingsRowV2>
                <SettingsRowV2
                  title={language.t("settings.models.config.minRun.name")}
                  info={
                    <>
                      {language.t("settings.models.config.minRun.desc")}{" "}
                      {language.t("settings.models.config.minRun.desc.more")}
                    </>
                  }
                >
                  <TextInputV2
                    class="w-24 max-w-full"
                    value={form.minRunSeconds}
                    onInput={(event) => setForm("minRunSeconds", event.currentTarget.value)}
                    inputmode="numeric"
                    aria-label={language.t("settings.models.config.minRun.name")}
                    placeholder={
                      inheritedMinRunMs === undefined
                        ? language.t("settings.models.config.defaultPlaceholder")
                        : String(Math.round(inheritedMinRunMs / 1000))
                    }
                  />
                </SettingsRowV2>
                <SettingsRowV2
                  title={language.t("settings.models.config.prefillTimeout.name")}
                  info={
                    <>
                      {language.t("settings.models.config.prefillTimeout.desc")}{" "}
                      {language.t("settings.models.config.prefillTimeout.desc.more")}
                    </>
                  }
                >
                  <TextInputV2
                    class="w-24 max-w-full"
                    value={form.prefillTimeoutSeconds}
                    onInput={(event) => setForm("prefillTimeoutSeconds", event.currentTarget.value)}
                    inputmode="numeric"
                    aria-label={language.t("settings.models.config.prefillTimeout.name")}
                    placeholder={
                      inheritedPrefillTimeoutMs === undefined
                        ? language.t("settings.models.config.defaultPlaceholder")
                        : String(Math.round(inheritedPrefillTimeoutMs / 1000))
                    }
                  />
                </SettingsRowV2>
              </SettingsListV2>
              <p class="mt-2 text-[11px] leading-relaxed text-v2-text-text-faint">
                {language.t("settings.models.config.scheduler.note")}
              </p>
              <Show when={endpointPeers().length > 0}>
                <p class="mt-1 text-[11px] leading-relaxed text-v2-text-text-faint">
                  {language.t("settings.models.config.endpointClaim", { list: endpointPeers().join(", ") })}
                </p>
              </Show>
            </div>
          </div>
        </KobalteTabs.Content>
      </KobalteTabs>

      <div class="model-config-actions flex items-center justify-end gap-2 border-t border-v2-border-border-base px-4 py-3">
        <ButtonV2 size="normal" variant="ghost-muted" disabled={isDefault()} onClick={() => void makeDefault()}>
          {isDefault()
            ? language.t("settings.models.config.default.isDefault")
            : language.t("settings.models.config.default.make")}
        </ButtonV2>
        <ButtonV2 size="normal" variant="ghost-muted" onClick={() => props.onDismiss()}>
          {language.t("common.cancel")}
        </ButtonV2>
        <ButtonV2
          size="normal"
          variant="gold"
          disabled={!form.modelID.trim() || !form.modelName.trim() || saving()}
          onClick={() => void save()}
        >
          {language.t("common.save")}
        </ButtonV2>
      </div>
    </div>
  )
}
