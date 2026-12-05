import { Component, For, Show, createSignal, onCleanup, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { Dialog } from "@novaclaw/ui/v2/dialog-v2"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { Icon } from "@novaclaw/ui/v2/icon"
import { ProviderIcon } from "@novaclaw/ui/provider-icon"
import { useDialog } from "@novaclaw/ui/context/dialog"
import { useLanguage } from "@/context/language"
import { useServerSync } from "@/context/server-sync"
import { showToast } from "@/utils/toast"
import {
  localModelInstall,
  localModelStatus,
  localModelStop,
  providerPresets,
  providerProbe,
  type LocalModelStatus,
  type ProbeResult,
  type ProviderPreset,
} from "@/utils/fs-api"
import { matchPreset } from "@/utils/model-presets"
import { endpointCredentialPatch } from "./endpoint-credentials"
import { providerIdForUrl } from "@novaclaw/schema/endpoint"
import { endpointKey } from "@novaclaw/schema/endpoint"
import { ConfigLocalRuntime } from "@novaclaw/core/config/local-runtime"
import { ModelV2 } from "@novaclaw/core/model"
import type { ServerConnection } from "@/context/server"

const PROVIDER_ID = /^[a-z0-9][a-z0-9-_]*$/
const OPENAI_COMPATIBLE = "@ai-sdk/openai-compatible"

export const providerIDFromEndpoint = (input: string): string => {
  let source = input.trim().toLowerCase()
  try {
    const url = new URL(source)
    source = `${url.hostname}${url.port ? `-${url.port}` : ""}${url.pathname}`
  } catch {
    // An incomplete URL is still useful while the user types; validation remains the probe's job.
  }
  return (
    source
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "endpoint"
  )
}

export const DialogNewModel: Component<{
  http: ServerConnection.HttpBase
  directory: string
  initialEndpoint?: string
  onTrainable?: () => void
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const serverSync = useServerSync()
  const t = language.t

  const [presets, setPresets] = createSignal<Record<string, ProviderPreset>>({})
  const [localSweep, setLocalSweep] = createSignal<ConfigLocalRuntime.SweepResult>()

  const [step, setStep] = createSignal<"pick" | "local" | "connect" | "choose">("pick")
  const [presetID, setPresetID] = createSignal<string>()
  const [form, setForm] = createStore({ baseURL: "", providerID: "", apiKey: "" })
  const [probing, setProbing] = createSignal(false)
  const [result, setResult] = createSignal<ProbeResult>()
  const [picked, setPicked] = createStore<Record<string, boolean>>({})
  const [filter, setFilter] = createSignal("")
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [managed, setManaged] = createSignal<LocalModelStatus>()
  const [managedContext, setManagedContext] = createSignal<number>()

  const config = () =>
    serverSync().data.config as {
      endpoint_credentials?: Record<string, string>
      models?: Record<string, { url?: string; name?: string; request?: { body?: Record<string, unknown> } }>
    }
  const preset = (): ProviderPreset | undefined => {
    const id = presetID()
    return id === undefined || id === "custom" ? undefined : presets()[id]
  }
  const configuredURLs = () =>
    Object.values(config().models ?? {}).flatMap((entry) => (typeof entry.url === "string" ? [entry.url] : []))
  const configuredIDs = () =>
    Object.values(config().models ?? {}).flatMap((entry) =>
      typeof entry.url === "string" ? [providerIdForUrl(entry.url, "")] : [],
    )
  const freeProviderID = (base: string) => ConfigLocalRuntime.uniqueProviderID(base, configuredIDs())
  const providerIDAtURL = (baseURL: string) => {
    const target = baseURL.trim().replace(/\/+$/, "")
    if (!target) return undefined
    const known = configuredURLs().some((url) => url.trim().replace(/\/+$/, "") === target)
    return known ? providerIdForUrl(target, target) : undefined
  }
  onMount(() => {
    const abort = new AbortController()
    void providerPresets(props.http, { directory: props.directory, signal: abort.signal })
      .then((value) => {
        if (!abort.signal.aborted) setPresets(value)
      })
      .catch(() => undefined)
    void localModelStatus(props.http, { directory: props.directory, signal: abort.signal })
      .then((value) => {
        if (!abort.signal.aborted) {
          setManaged(value)
          setManagedContext(value.context ?? value.recommendedContext)
        }
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))
      })
    void ConfigLocalRuntime.sweep({
      probe: (localCandidate) =>
        providerProbe(props.http, {
          directory: props.directory,
          providerID: freeProviderID(localCandidate.id),
          baseURL: localCandidate.baseURL,
          signal: abort.signal,
        }),
    }).then((value) => {
      if (!abort.signal.aborted) setLocalSweep(value)
    })
    onCleanup(() => abort.abort())
  })
  const localFound = (): readonly ConfigLocalRuntime.Outcome[] => {
    const result = localSweep()
    return result === undefined ? [] : ConfigLocalRuntime.excludeConfigured(result.adoptable, configuredURLs())
  }
  const localUnavailable = () => {
    const result = localSweep()
    return result !== undefined && !result.ran
  }

  const effectiveProviderID = () =>
    presetID() === "custom"
      ? form.providerID.trim() || providerIDAtURL(form.baseURL) || freeProviderID(providerIDFromEndpoint(form.baseURL))
      : form.providerID.trim()
  const savedKey = () => {
    const configured = endpointKey(form.baseURL)
    if (configured === undefined) return false
    return (config().endpoint_credentials?.[configured] ?? "") !== ""
  }
  const discoveredModels = () => result()?.models ?? []
  const validID = () => {
    if (effectiveProviderID().trim() === "") return false
    const typed = form.providerID.trim()
    return presetID() !== "custom" || typed === "" || PROVIDER_ID.test(typed)
  }
  const canDiscover = () => !!form.baseURL.trim() && validID() && !probing()
  const pickedIDs = () => discoveredModels().filter((id) => picked[id])
  const pickFirst = (models: readonly string[]) => {
    const first = models[0]
    if (first !== undefined) setPicked(first, true)
  }
  const visibleModels = () => {
    const query = filter().trim().toLowerCase()
    return query === "" ? discoveredModels() : discoveredModels().filter((id) => id.toLowerCase().includes(query))
  }
  const selectedCount = () => pickedIDs().length
  const selectAllVisible = () => {
    for (const id of visibleModels()) setPicked(id, true)
  }
  const clearPicked = () => {
    for (const id of discoveredModels()) setPicked(id, false)
  }
  const visiblePresets = () => Object.entries(presets()).filter(([, entry]) => entry.hidden !== true)
  const discoveredLimits = (id: string) => result()?.limits?.[id]
  const tokenLabel = (tokens: number) =>
    tokens >= 1024 && tokens % 1024 === 0 ? `${tokens / 1024}K` : tokens.toLocaleString()
  const limitDescription = (id: string) => {
    const limits = discoveredLimits(id)
    if (limits?.context !== undefined && limits.output !== undefined)
      return t("settings.models.new.limits.reported", {
        context: tokenLabel(limits.context),
        output: tokenLabel(limits.output),
      })
    if (limits?.context !== undefined)
      return t("settings.models.new.limits.contextOnly", {
        context: tokenLabel(limits.context),
        output: tokenLabel(ModelV2.DEFAULT_LIMIT.output),
      })
    if (limits?.output !== undefined)
      return t("settings.models.new.limits.outputOnly", {
        context: tokenLabel(ModelV2.DEFAULT_LIMIT.context),
        output: tokenLabel(limits.output),
      })
    return t("settings.models.new.limits.unknown", {
      context: tokenLabel(ModelV2.DEFAULT_LIMIT.context),
      output: tokenLabel(ModelV2.DEFAULT_LIMIT.output),
    })
  }

  const statusMessage = (r: ProbeResult): string => {
    switch (r.status) {
      case "unreachable":
        return t("settings.models.probe.unreachable")
      case "auth":
        return t("settings.models.probe.auth")
      case "no-url":
        return t("settings.models.probe.noUrl")
      case "model-missing":
        return t("settings.models.probe.missing")
      case "error":
        return `${t("settings.models.probe.error")}${r.detail ? ` (${r.detail})` : ""}`
      default:
        return ""
    }
  }

  const choose = (id: string, entry: ProviderPreset) => {
    setPresetID(id)
    setForm({
      baseURL: entry.baseURL ?? "",
      providerID: id,
      apiKey: "",
    })
    setResult(undefined)
    setError(undefined)
    setStep("connect")
  }

  onMount(() => {
    const offered = props.initialEndpoint?.trim()
    if (!offered) return
    setPresetID("custom")
    setForm({ baseURL: offered, providerID: providerIDFromEndpoint(offered), apiKey: "" })
    setStep("connect")
  })

  const chooseCustom = () => {
    setPresetID("custom")
    setForm({ baseURL: "", providerID: "", apiKey: "" })
    setResult(undefined)
    setError(undefined)
    setStep("connect")
  }

  const adoptLocal = (outcome: ConfigLocalRuntime.Outcome) => {
    const found = outcome.candidate
    setPresetID("custom")
    setForm({
      baseURL: found.baseURL,
      providerID: freeProviderID(found.id),
      apiKey: "",
    })
    setError(undefined)
    if (outcome.kind === "found") {
      setResult({
        status: "ok",
        models: outcome.models,
        ...(outcome.limits === undefined ? {} : { limits: outcome.limits }),
      })
      setFilter("")
      pickFirst(outcome.models)
      setStep("choose")
      return
    }
    setResult(undefined)
    setStep("connect")
  }

  const discover = async () => {
    if (!canDiscover()) return
    setProbing(true)
    setResult(undefined)
    setError(undefined)
    const r = await providerProbe(props.http, {
      directory: props.directory,
      providerID: effectiveProviderID(),
      baseURL: form.baseURL.trim(),
      apiKey: form.apiKey.trim() || undefined,
      authStyle: preset()?.authStyle,
    }).catch((e): ProbeResult => ({ status: "error", detail: String(e).slice(0, 200) }))
    setProbing(false)
    setResult(r)
    if (r.baseURL && r.baseURL !== form.baseURL.trim()) setForm("baseURL", r.baseURL)
    if (!r.models || r.models.length === 0) {
      setError(statusMessage(r) || t("settings.models.new.noModels"))
      return
    }
    setFilter("")
    pickFirst(r.models)
    setStep("choose")
  }

  const saveProvider = async (input: {
    providerID: string
    baseURL: string
    ids: readonly string[]
    limits: Readonly<Record<string, { readonly context?: number; readonly output?: number }>>
    apiKey?: string
    apiPackage?: string
    requestBody?: Readonly<Record<string, unknown>>
  }) => {
    if (!input.ids.length || saving()) return
    setSaving(true)
    setError(undefined)
    try {
      const providerID = input.providerID
      const key = input.apiKey?.trim() ?? ""
      const modelsObj: Record<
        string,
        {
          name: string
          url: string
          api: { id: string; type: "aisdk"; package: string }
          limit: { context: number; output: number }
          request?: { body: Record<string, unknown> }
        }
      > = {}
      for (const id of input.ids) {
        const familyPreset = matchPreset(id)
        const limits = input.limits[id]
        modelsObj[id] = {
          name: id,
          url: input.baseURL,
          api: { id, type: "aisdk", package: input.apiPackage ?? OPENAI_COMPATIBLE },
          limit: {
            context: limits?.context ?? ModelV2.DEFAULT_LIMIT.context,
            output: limits?.output ?? ModelV2.DEFAULT_LIMIT.output,
          },
          ...(familyPreset === undefined && input.requestBody === undefined
            ? {}
            : { request: { body: { ...(familyPreset?.body ?? {}), ...(input.requestBody ?? {}) } } }),
        }
      }
      const credentials = key ? endpointCredentialPatch({ url: input.baseURL, next: key }) : undefined
      await serverSync().updateConfig({
        models: modelsObj,
        ...(credentials === undefined ? {} : { endpoint_credentials: credentials }),
      } as never)
      const refreshed = await serverSync().refetchProviders()
      const groupID = providerIdForUrl(input.baseURL, input.ids[0] ?? providerID)
      const visible = new Set((refreshed?.models.get(groupID) ?? []).map((model) => model.id))
      const missing = input.ids.filter((id) => !visible.has(id))
      if (missing.length > 0) {
        throw new Error(t("settings.models.new.refreshMissing", { count: missing.length }))
      }
      showToast({
        variant: "success",
        icon: "circle-check",
        title: t("settings.models.new.toast.added", { count: input.ids.length }),
      })
      dialog.close()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const add = () =>
    saveProvider({
      providerID: effectiveProviderID(),
      baseURL: form.baseURL.trim(),
      ids: pickedIDs(),
      limits: result()?.limits ?? {},
      apiKey: form.apiKey,
      apiPackage: preset()?.api,
    })

  const useManaged = async (status: LocalModelStatus) => {
    if (!status.baseURL || !status.modelID) return
    const providerID = freeProviderID("local")
    await saveProvider({
      providerID,
      baseURL: status.baseURL,
      ids: [status.modelID],
      limits: {
        [status.modelID]: { context: status.context, output: status.output },
      },
      requestBody: { thinkingBudget: 0, chat_template_kwargs: { enable_thinking: false } },
    })
  }

  let managedPoll: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => managedPoll && clearTimeout(managedPoll))
  const refreshManaged = async (): Promise<void> => {
    const status = await localModelStatus(props.http, { directory: props.directory }).catch((cause) => {
      setError(cause instanceof Error ? cause.message : String(cause))
      return undefined
    })
    if (!status) return
    setManaged(status)
    if (status.context !== undefined) setManagedContext(status.context)
    if (status.stage === "installed" || status.stage === "ready") {
      await useManaged(status)
      return
    }
    if (status.stage === "error") return
    managedPoll = setTimeout(() => void refreshManaged(), 750)
  }
  const installManaged = async (profileID: string) => {
    setError(undefined)
    const status = await localModelInstall(props.http, {
      directory: props.directory,
      profileID,
      context: managedContext(),
    }).catch((cause) => {
      setError(cause instanceof Error ? cause.message : String(cause))
      return undefined
    })
    if (!status) return
    setManaged(status)
    if (status.stage === "installed" || status.stage === "ready") await useManaged(status)
    else if (status.stage !== "error") managedPoll = setTimeout(() => void refreshManaged(), 500)
  }

  const cancelManaged = async () => {
    if (!managedBusy()) return
    if (managedPoll) clearTimeout(managedPoll)
    managedPoll = undefined
    setError(undefined)
    const status = await localModelStop(props.http, { directory: props.directory }).catch((cause) => {
      setError(cause instanceof Error ? cause.message : String(cause))
      return undefined
    })
    if (!status) return
    setManaged(status)
  }

  const Field = (p: { field: "baseURL" | "apiKey"; type?: string; placeholder?: string }) => (
    <div class="flex flex-col gap-1.5">
      <label class="text-[12px] font-medium text-v2-text-text-faint">
        {t(`settings.models.new.field.${p.field}.label`)}
      </label>
      <TextInputV2
        type={p.type ?? "text"}
        appearance="base"
        value={form[p.field]}
        onInput={(event) => setForm(p.field, event.currentTarget.value)}
        placeholder={p.placeholder ?? t(`settings.models.new.field.${p.field}.placeholder`)}
        spellcheck={false}
        autocorrect="off"
        autocomplete="off"
        autocapitalize="off"
      />
    </div>
  )

  const BackButton = (p: { to: "pick" | "connect" }) => (
    <button
      type="button"
      class="flex items-center gap-1 self-start text-[12px] font-medium text-v2-text-text-muted hover:text-v2-text-text-base transition-colors"
      onClick={() => {
        setError(undefined)
        if (p.to === "pick") setResult(undefined)
        setStep(p.to)
      }}
    >
      <Icon name="chevron-down" size="normal" class="rotate-90" />
      {t("settings.models.new.back")}
    </button>
  )

  const managedBusy = () => {
    const stage = managed()?.stage
    return (
      stage === "checking" ||
      stage === "downloading-runtime" ||
      stage === "installing-runtime" ||
      stage === "downloading-model" ||
      stage === "starting"
    )
  }
  const bytesLabel = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(bytes < 10 * 1024 ** 3 ? 1 : 0)} GB`
  const progress = () => {
    const status = managed()
    if (!status?.completed || !status.total) return undefined
    return Math.min(100, Math.round((status.completed / status.total) * 100))
  }

  return (
    <Dialog size="content">
      <div class="flex w-[min(32rem,calc(100vw-32px))] max-w-full flex-col gap-4 px-7 py-7">
        <div class="flex flex-col gap-1 text-center">
          <span class="text-[17px] font-semibold text-v2-text-text-base">
            {step() === "connect"
              ? t("settings.models.new.connect.title", { name: form.baseURL || "…" })
              : step() === "local"
                ? t("settings.models.new.managed.title")
                : t("settings.models.new.title")}
          </span>
          <span class="text-[13px] font-medium text-v2-text-text-muted">
            {step() === "pick"
              ? t("settings.models.new.description")
              : step() === "local"
                ? t("settings.models.new.managed.description")
                : t("settings.models.new.connect.description")}
          </span>
        </div>

        <Show when={step() === "pick"}>
          <div class="flex flex-col gap-3">
            {/* S0 — a model server already running on the instance's machine. Above the presets and
                above Custom endpoint, because it is the only option here that needs no typing at
                all: one click and the model list is already in hand. */}
            <Show when={localSweep() === undefined}>
              <span class="text-[11px] text-v2-text-text-faint">{t("settings.models.new.local.checking")}</span>
            </Show>
            <Show when={localFound().length > 0}>
              <div class="flex flex-col gap-2">
                <span class="text-[12px] font-medium text-v2-text-text-faint">
                  {t("settings.models.new.local.title")}
                </span>
                <div class="grid grid-cols-2 gap-2">
                  <For each={localFound()}>
                    {(outcome) => (
                      <button
                        type="button"
                        data-action="new-model-local"
                        class="flex flex-col items-start gap-1.5 rounded-xl px-3.5 py-3 text-left ring-1 ring-v2-text-text-accent bg-v2-background-bg-layer-01 hover:bg-v2-background-bg-layer-02 transition-colors"
                        onClick={() => adoptLocal(outcome)}
                      >
                        <span class="flex items-center gap-2">
                          <Icon name="server" size="normal" class="shrink-0 text-v2-icon-icon-accent" />
                          {/* The ADDRESS is what we verified, so the address is what the card claims.
                              Ruling 2: a `/v1/models` answer on a conventional port does not prove
                              which program answered — the runtime name is a hint, and reads as one. */}
                          <span class="text-[13px] font-semibold text-v2-text-text-base">
                            {`localhost:${outcome.candidate.port}`}
                          </span>
                        </span>
                        <span class="text-[11px] leading-snug text-v2-text-text-faint">
                          {outcome.kind === "found"
                            ? t("settings.models.new.local.models", { count: outcome.models.length })
                            : t("settings.models.new.local.needsKey")}
                          {" · "}
                          {t("settings.models.new.local.usually", { runtime: outcome.candidate.usually })}
                        </span>
                      </button>
                    )}
                  </For>
                </div>
              </div>
            </Show>
            {/* Not "nothing found" — the probe itself could not run, and saying the former would be
                ruling 2's *a fault described falsely*. */}
            <Show when={localUnavailable()}>
              <span class="text-[11px] text-v2-text-text-faint">{t("settings.models.new.local.unavailable")}</span>
            </Show>
            <div class="grid grid-cols-2 gap-2">
              <button
                type="button"
                data-action="new-model-local"
                class="flex flex-col items-start gap-1.5 rounded-xl px-3.5 py-3 text-left ring-1 ring-v2-border-border-base hover:bg-v2-background-bg-layer-01 transition-colors"
                onClick={() => {
                  setError(undefined)
                  setStep("local")
                  if (!managed()) void refreshManaged()
                }}
              >
                <span class="flex items-center gap-2">
                  <Icon name="cpu" size="normal" class="shrink-0 text-v2-icon-icon-accent" />
                  <span class="text-[13px] font-semibold text-v2-text-text-base">
                    {t("settings.models.new.managed.name")}
                  </span>
                </span>
                <span class="text-[11px] leading-snug text-v2-text-text-faint">
                  {t("settings.models.new.managed.card")}
                </span>
              </button>
              {/* Custom endpoint FIRST (owner, 2026-07-27). It used to trail every branded preset, which
                  had the priority backwards: NovaClaw's own story is "point it at your own model" — a local
                  vLLM / SGLang endpoint or the bundled llama.cpp — and that is also the path a user with no
                  models at all is most likely arriving on, since the picker now sends them straight here.
                  ⚠️ S0 sits ABOVE this, not in place of it: a found runtime is the same story with the
                  typing already done, and when nothing is found this is still the first card.

                  🔴 The `<For>` below used to render five BRANDED PUBLIC-CLOUD cards — DeepSeek, OpenAI,
                  Anthropic, Moonshot, Z.ai — described here as "the convenience". They shipped as builtins
                  and are deleted (Codex review NC-SEC-014): a first-party card that collects a vendor key
                  and then streams the session's prompts, project grounding, recalled memory and attachments
                  to a commercial endpoint is the paid-API/data-egress mode the product contract forbids
                  outright (AGENTS.md, design principle 4). The loop STAYS, because `provider_presets` is a
                  runtime store and a user's own entry — a Spark on the LAN, a box at 10.0.0.5 — belongs
                  here exactly as before. On a clean install it renders nothing, which is why the two cards
                  above it are the whole first screen and must remain self-sufficient. */}
              <Show when={props.onTrainable}>
                {(open) => (
                  <button
                    type="button"
                    data-action="new-model-trainable"
                    class="flex flex-col items-start gap-1.5 rounded-xl px-3.5 py-3 text-left ring-1 ring-v2-text-text-accent hover:bg-v2-background-bg-layer-01 transition-colors"
                    onClick={() => {
                      dialog.close()
                      open()()
                    }}
                  >
                    <span class="flex items-center gap-2">
                      <Icon name="brain" size="normal" class="shrink-0 text-v2-icon-icon-accent" />
                      <span class="text-[13px] font-semibold text-v2-text-text-base">{t("settings.models.new.trainable.name")}</span>
                    </span>
                    <span class="text-[11px] leading-snug text-v2-text-text-faint">{t("settings.models.new.trainable.card")}</span>
                  </button>
                )}
              </Show>
              <button
                type="button"
                data-action="new-model-custom"
                class="flex flex-col items-start gap-1.5 rounded-xl px-3.5 py-3 text-left ring-1 ring-v2-border-border-base hover:bg-v2-background-bg-layer-01 transition-colors"
                onClick={chooseCustom}
              >
                <span class="flex items-center gap-2">
                  <Icon name="sliders" size="normal" class="shrink-0 text-v2-icon-icon-accent" />
                  <span class="text-[13px] font-semibold text-v2-text-text-base">
                    {t("settings.models.new.custom.name")}
                  </span>
                </span>
                <span class="text-[11px] leading-snug text-v2-text-text-faint">
                  {t("settings.models.new.custom.description")}
                </span>
              </button>
              <For each={visiblePresets()}>
                {([id, entry]) => (
                  <button
                    type="button"
                    class="flex flex-col items-start gap-1.5 rounded-xl px-3.5 py-3 text-left ring-1 ring-v2-border-border-base hover:bg-v2-background-bg-layer-01 transition-colors"
                    onClick={() => choose(id, entry)}
                  >
                    <span class="flex items-center gap-2">
                      <ProviderIcon id={id} class="size-4 shrink-0" />
                      <span class="text-[13px] font-semibold text-v2-text-text-base">{entry.name ?? id}</span>
                    </span>
                    <Show when={entry.description}>
                      <span class="text-[11px] leading-snug text-v2-text-text-faint">{entry.description}</span>
                    </Show>
                  </button>
                )}
              </For>
            </div>
          </div>
        </Show>

        <Show when={step() === "local"}>
          <div class="flex flex-col gap-3">
            <BackButton to="pick" />
            <Show
              when={managed()}
              fallback={
                <span class="select-text text-[12px] text-v2-text-text-faint">
                  {error() ?? t("settings.models.new.managed.checking")}
                </span>
              }
            >
              {(status) => (
                <div class="flex flex-col gap-3">
                  <Show when={!status().supported}>
                    <div class="rounded-xl bg-v2-background-bg-layer-01 px-3.5 py-3 text-[12px] text-v2-state-fg-danger ring-1 ring-v2-border-border-base">
                      {t("settings.models.new.managed.unsupported", { platform: status().platform })}
                    </div>
                  </Show>
                  <For each={status().profiles}>
                    {(profile) => (
                      <div class="flex flex-col gap-3 rounded-xl px-4 py-4 ring-1 ring-v2-border-border-base">
                        <div class="flex items-start justify-between gap-3">
                          <div class="flex min-w-0 flex-col gap-1">
                            <span class="text-[14px] font-semibold text-v2-text-text-base">{profile.name}</span>
                            <span class="text-[12px] leading-snug text-v2-text-text-muted">{profile.description}</span>
                          </div>
                          <span class="shrink-0 rounded-full bg-v2-background-bg-layer-02 px-2 py-1 text-[10px] font-medium text-v2-text-text-faint">
                            {profile.quant}
                          </span>
                        </div>
                        <div class="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-v2-text-text-faint">
                          <span>
                            {t("settings.models.new.managed.download", { size: bytesLabel(profile.downloadBytes) })}
                          </span>
                          <span>
                            {t("settings.models.new.managed.memory", { size: bytesLabel(profile.minimumMemoryBytes) })}
                          </span>
                          <span>
                            {t("settings.models.new.managed.context", {
                              count: tokenLabel(managedContext() ?? status().recommendedContext),
                            })}
                          </span>
                          <span>{profile.license}</span>
                        </div>
                        <div class="flex items-center gap-1.5">
                          <span class="mr-1 text-[11px] text-v2-text-text-faint">
                            {t("settings.models.new.managed.contextChoice")}
                          </span>
                          <For each={profile.contexts}>
                            {(value) => (
                              <button
                                type="button"
                                class="rounded-lg px-2.5 py-1 text-[11px] font-medium ring-1 transition-colors"
                                classList={{
                                  "bg-v2-background-bg-layer-02 text-v2-text-text-base ring-v2-text-text-accent":
                                    managedContext() === value,
                                  "text-v2-text-text-muted ring-v2-border-border-base hover:bg-v2-background-bg-layer-01":
                                    managedContext() !== value,
                                }}
                                disabled={managedBusy()}
                                aria-pressed={managedContext() === value}
                                onClick={() => setManagedContext(value)}
                              >
                                {tokenLabel(value)}
                              </button>
                            )}
                          </For>
                          <Show when={managedContext() === status().recommendedContext}>
                            <span class="text-[10px] text-v2-text-text-faint">
                              {t("settings.models.new.managed.recommended")}
                            </span>
                          </Show>
                        </div>
                        <Show when={status().profileID === profile.id && status().message}>
                          <div class="flex flex-col gap-1.5">
                            <span class="select-text text-[12px] text-v2-text-text-muted">{status().message}</span>
                            <Show when={progress() !== undefined}>
                              <div class="h-1.5 overflow-hidden rounded-full bg-v2-background-bg-layer-02">
                                <div
                                  class="h-full rounded-full bg-v2-icon-icon-accent transition-[width]"
                                  style={{ width: `${progress()}%` }}
                                />
                              </div>
                              <span class="text-[10px] text-v2-text-text-faint">
                                {t("settings.models.new.managed.progress", { percent: progress() ?? 0 })}
                              </span>
                            </Show>
                          </div>
                        </Show>
                        <Show when={status().preflight?.issues.length}>
                          <For each={status().preflight?.issues}>
                            {(issue) => <span class="select-text text-[11px] text-v2-state-fg-danger">{issue}</span>}
                          </For>
                        </Show>
                        <Show when={status().stage === "error" && status().profileID === profile.id}>
                          <span class="select-text whitespace-pre-wrap text-[11px] text-v2-state-fg-danger">
                            {status().detail ?? status().message}
                          </span>
                        </Show>
                        <div class="flex items-center gap-2">
                          <ButtonV2
                            size="normal"
                            variant="gold"
                            disabled={
                              !status().supported ||
                              managedBusy() ||
                              saving() ||
                              (managedContext() === status().context && status().preflight?.ok === false)
                            }
                            onClick={() =>
                              (status().stage === "installed" || status().stage === "ready") &&
                              managedContext() === status().context
                                ? void useManaged(status())
                                : void installManaged(profile.id)
                            }
                          >
                            {(status().stage === "installed" || status().stage === "ready") &&
                            managedContext() === status().context
                              ? t("settings.models.new.managed.use")
                              : managedBusy()
                                ? t("settings.models.new.managed.working")
                                : t("settings.models.new.managed.install")}
                          </ButtonV2>
                          <Show when={managedBusy() && status().profileID === profile.id}>
                            <ButtonV2
                              size="normal"
                              variant="neutral"
                              disabled={status().stage === "stopping"}
                              onClick={() => void cancelManaged()}
                            >
                              {t("settings.models.new.managed.cancel")}
                            </ButtonV2>
                          </Show>
                        </div>
                      </div>
                    )}
                  </For>
                </div>
              )}
            </Show>
            <Show when={managed() && error()}>
              <span class="select-text text-[12px] text-v2-state-fg-danger">{error()}</span>
            </Show>
          </div>
        </Show>

        <Show when={step() === "connect"}>
          <div class="flex flex-col gap-3">
            <BackButton to="pick" />
            <Field field="baseURL" />
            <div class="flex flex-col gap-1.5">
              <Field
                field="apiKey"
                type="password"
                placeholder={savedKey() ? t("settings.models.new.field.apiKey.keep") : undefined}
              />
              <Show when={preset()?.keyURL}>
                {(url) => (
                  <a
                    href={url()}
                    target="_blank"
                    rel="noreferrer"
                    class="flex items-center gap-1 self-start text-[12px] font-medium text-v2-text-text-accent hover:underline"
                  >
                    {t("settings.models.new.getKey")}
                    <Icon name="share" size="normal" />
                  </a>
                )}
              </Show>
              <span class="text-[11px] text-v2-text-text-faint">{t("settings.models.new.keyHint")}</span>
            </div>
            <ButtonV2 size="normal" variant="gold" disabled={!canDiscover()} onClick={() => void discover()}>
              {probing() ? t("settings.models.new.discovering") : t("settings.models.new.discover")}
            </ButtonV2>
            <Show when={error()}>
              <span class="text-[12px] text-v2-state-fg-danger">{error()}</span>
            </Show>
          </div>
        </Show>

        <Show when={step() === "choose"}>
          <div class="flex flex-col gap-2">
            <BackButton to="connect" />
            <div class="flex items-baseline justify-between gap-2">
              <label class="text-[12px] font-medium text-v2-text-text-faint">
                {t("settings.models.new.pick", { count: discoveredModels().length })}
              </label>
              <span class="shrink-0 text-[11px] tabular-nums text-v2-text-text-faint">
                {t("settings.models.new.selected", {
                  selected: selectedCount(),
                  count: discoveredModels().length,
                })}
              </span>
            </div>
            {/* Teach the default rather than leaving an unexplained single checkbox. */}
            <span class="text-[11px] leading-snug text-v2-text-text-faint">
              {t("settings.models.new.pickHint")}
            </span>
            <Show when={discoveredModels().length > 8}>
              <TextInputV2
                appearance="base"
                value={filter()}
                onInput={(event) => setFilter(event.currentTarget.value)}
                placeholder={t("settings.models.new.filter")}
                spellcheck={false}
                autocorrect="off"
                autocomplete="off"
                autocapitalize="off"
              />
            </Show>
            <div class="flex items-center gap-3 text-[11px] font-medium">
              <button
                type="button"
                class="text-v2-text-text-accent hover:underline"
                onClick={selectAllVisible}
              >
                {t("settings.models.new.selectAll")}
              </button>
              <button
                type="button"
                class="text-v2-text-text-muted hover:text-v2-text-text-base"
                onClick={clearPicked}
              >
                {t("settings.models.new.clear")}
              </button>
            </div>
            <div class="-mx-1 flex max-h-[36vh] flex-col gap-1.5 overflow-y-auto overflow-x-hidden px-1">
              <Show when={discoveredModels().length > 0 && visibleModels().length === 0}>
                <span class="px-3 py-2 text-[12px] text-v2-text-text-faint">
                  {t("settings.models.new.filterEmpty")}
                </span>
              </Show>
              <For each={visibleModels()}>
                {(id) => (
                  <button
                    type="button"
                    class="flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px] ring-1 transition-colors"
                    classList={{
                      "ring-v2-text-text-accent bg-v2-background-bg-layer-02 text-v2-text-text-base": !!picked[id],
                      "ring-v2-border-border-base text-v2-text-text-muted hover:bg-v2-background-bg-layer-01":
                        !picked[id],
                    }}
                    aria-pressed={!!picked[id]}
                    onClick={() => setPicked(id, !picked[id])}
                  >
                    <span class="min-w-0 flex flex-col gap-0.5">
                      <span class="truncate">{id}</span>
                      <span class="text-[10px] leading-snug text-v2-text-text-faint">{limitDescription(id)}</span>
                    </span>
                    <span class="ml-auto flex shrink-0 items-center gap-2">
                      <Show when={matchPreset(id)}>
                        {(familyPreset) => (
                          <span class="text-[11px] text-v2-text-text-faint">
                            {t("settings.models.new.preset", { family: familyPreset().family })}
                          </span>
                        )}
                      </Show>
                      <Show when={picked[id]}>
                        <Icon name="check" size="normal" class="shrink-0 text-v2-icon-icon-accent" />
                      </Show>
                    </span>
                  </button>
                )}
              </For>
            </div>
            <Show when={error()}>
              <span class="text-[12px] text-v2-state-fg-danger">{error()}</span>
            </Show>
          </div>
        </Show>

        <div class="flex items-center justify-end gap-2 pt-1">
          <ButtonV2 size="normal" variant="ghost-muted" onClick={() => dialog.close()}>
            {t("common.cancel")}
          </ButtonV2>
          <Show when={step() === "choose"}>
            <ButtonV2
              size="normal"
              variant="gold"
              disabled={!pickedIDs().length || saving()}
              onClick={() => void add()}
            >
              {t("settings.models.new.add", { count: pickedIDs().length })}
            </ButtonV2>
          </Show>
        </div>
      </div>
    </Dialog>
  )
}
