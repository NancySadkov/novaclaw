import { type Component, For, Show, createMemo, createSignal, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { Dialog } from "@novaclaw/ui/v2/dialog-v2"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { SelectV2 } from "@novaclaw/ui/v2/select-v2"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { TextareaV2 } from "@novaclaw/ui/v2/textarea-v2"
import { useDialog } from "@novaclaw/ui/context/dialog"
import { providerIdForUrl } from "@novaclaw/schema/endpoint"
import type { V2TrainGetResponse, V2TrainPipelineDiscoverResponse } from "@novaclaw/sdk/v2/client"
import { useConfirm } from "@/components/dialog-confirm"
import { RequiresLevel } from "@/context/expertise"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import { useServerSync } from "@/context/server-sync"
import { createSettledResource } from "@/utils/settled-resource"
import { instanceFetchResponse } from "@/utils/instance-fetch"
import { saveFile } from "@/utils/save-file"
import { showToast } from "@/utils/toast"
import { formatTokenCount, parseTokenCount } from "@/utils/token-count"
import { healthDot, healthKey } from "./officer-train"
import { SettingsExplainV2 } from "./explain"
import { SettingsListV2 } from "./parts/list"
import { SettingsRowV2 } from "./parts/row"

type ServerCtx = ReturnType<ReturnType<typeof useGlobal>["ensureServerCtx"]>
type TrainStatus = V2TrainGetResponse
type Pipeline = TrainStatus["pipelines"][number]
type Template = TrainStatus["templates"][number]
type Discovered = NonNullable<V2TrainPipelineDiscoverResponse["pipeline"]>
type BoxStep = "install" | "stop" | "serve"

export interface ModelChoice {
  readonly ref: string
  readonly name: string
}

const OPENAI_COMPATIBLE = "@ai-sdk/openai-compatible"
const DEFAULT_CONTEXT = 32768
const DEFAULT_OUTPUT = 8192

const DESCRIBED_VALUES = new Set(["HOST", "PORT", "GPU_GB", "CONTEXT", "EPOCHS", "LR", "FROZEN", "RANK", "WRITER_BODY", "WRITER_MODEL", "EAGER", "MAX_TOKENS", "WEIGHTS_GB", "KV_BYTES_PER_TOKEN", "GRAPH_GB", "SPECULATION", "DRAFT_GB", "VISION", "VISION_GB", "COMFYUI_URL", "TRAIN_BASE_GB", "TRAIN_GB_PER_1K"])

export const CONTEXT_CHOICES = [32_768, 65_536, 131_072, 262_144] as const

export const servingGb = (values: Readonly<Record<string, string>>, context: number): number | undefined => {
  const weights = Number(values["WEIGHTS_GB"])
  const perToken = Number(values["KV_BYTES_PER_TOKEN"])
  if (!Number.isFinite(weights) || !Number.isFinite(perToken) || weights <= 0 || perToken <= 0) return undefined
  const graphs =
    (values["EAGER"] === "1" ? 0 : Number(values["GRAPH_GB"] ?? 8)) +
    (values["SPECULATION"] === "dflash2" ? Number(values["DRAFT_GB"] ?? 4) : 0) +
    (values["VISION"] === "0" ? 0 : Number(values["VISION_GB"] ?? 2))
  return Math.round((weights + (Number.isFinite(graphs) ? graphs : 0) + (context * perToken * 1.1) / 2 ** 30 + 0.5) * 10) / 10
}

const refusalOf = (error: unknown) => (error as { message?: string } | undefined)?.message ?? String(error)

const definitionOf = (pipeline: Pick<Pipeline, "about" | "setup" | "template" | "steps" | "values" | "servedModel" | "stepMinutes">) => ({
  about: pipeline.about,
  setup: pipeline.setup,
  template: pipeline.template,
  steps: pipeline.steps,
  values: pipeline.values,
  servedModel: pipeline.servedModel,
  stepMinutes: pipeline.stepMinutes,
})

export const endpointGuess = (model: string, entry: unknown): string => {
  const known = entry as { url?: unknown; api?: { url?: unknown } } | undefined
  const url = typeof known?.url === "string" ? known.url : typeof known?.api?.url === "string" ? known.api.url : undefined
  if (url !== undefined) return url
  const provider = model.slice(0, model.indexOf("/"))
  return /^[\w.-]+:\d+$/.test(provider) ? `http://${provider}/v1` : ""
}

export const modelRefFor = (url: string, id: string): string => `${providerIdForUrl(url.trim(), id)}/${id}`

const letIn = async (ctx: ServerCtx, host: string, user: string | undefined, password: string): Promise<{ ok: boolean; lines: readonly string[] }> => {
  if (password === "") return { ok: true, lines: [] }
  const response = await ctx.sdk.client.v2.train.pipeline.trust({ host, password, ...(user === undefined || user.trim() === "" ? {} : { user: user.trim() }) })
  if (response.error !== undefined || response.data === undefined) return { ok: false, lines: [refusalOf(response.error)] }
  return response.data
}

const PasswordField: Component<{ value: string; onInput: (value: string) => void; action: string }> = (props) => {
  const language = useLanguage()
  return (
    <TextInputV2
      appearance="base"
      type="password"
      autocomplete="off"
      placeholder={language.t("settings.pipeline.password.placeholder")}
      value={props.value}
      data-action={props.action}
      aria-label={language.t("settings.pipeline.password")}
      onInput={(event) => props.onInput(event.currentTarget.value)}
    />
  )
}

const BoxOutput: Component<{ lines: readonly string[] | undefined }> = (props) => (
  <Show when={props.lines !== undefined && props.lines.length > 0}>
    <pre class="max-h-[220px] overflow-auto whitespace-pre-wrap break-all rounded bg-v2-background-bg-deep p-2 text-[12px] text-v2-text-text-muted select-text">
      {props.lines?.join("\n")}
    </pre>
  </Show>
)

const useBox = (ctx: () => ServerCtx) => {
  const language = useLanguage()
  const [lines, setLines] = createSignal<readonly string[]>()
  const [busy, setBusy] = createSignal(false)
  const run = async (model: string, step: BoxStep | "check") => {
    setBusy(true)
    setLines([language.t(`settings.pipeline.running.${step}`)])
    try {
      if (step === "check") {
        const response = await ctx().sdk.client.v2.train.pipeline.check({ model })
        if (response.error !== undefined) throw new Error(refusalOf(response.error))
        const health = response.data?.health
        setLines(health === undefined ? [] : [language.t(health.alive ? "settings.pipeline.health.ready" : "settings.pipeline.health.dead"), health.detail])
        return health?.alive === true
      }
      const response = await ctx().sdk.client.v2.train.pipeline.box({ model, step })
      if (response.error !== undefined || response.data === undefined) throw new Error(refusalOf(response.error))
      setLines(response.data.lines)
      return response.data.ok
    } catch (error) {
      setLines([error instanceof Error ? error.message : String(error)])
      return false
    } finally {
      setBusy(false)
    }
  }
  return { lines, busy, run }
}

const ValuesEditor: Component<{ values: Record<string, string>; onChange: (key: string, value: string) => void }> = (props) => {
  const language = useLanguage()
  return (
    <SettingsListV2>
      <For each={Object.keys(props.values)}>
        {(key) => (
          <SettingsRowV2 title={key} description={DESCRIBED_VALUES.has(key) ? language.t(`settings.pipeline.value.${key}` as never) : ""}>
            <div class="w-[220px] max-w-full">
              <TextInputV2
                appearance="base"
                value={props.values[key] ?? ""}
                data-action="pipeline-value"
                data-key={key}
                aria-label={key}
                onInput={(event) => props.onChange(key, event.currentTarget.value)}
              />
            </div>
          </SettingsRowV2>
        )}
      </For>
    </SettingsListV2>
  )
}

export const DialogTrainableModel: Component<{ ctx: ServerCtx; models: readonly ModelChoice[]; onDone?: () => void }> = (props) => {
  const language = useLanguage()
  const dialog = useDialog()
  const serverSync = useServerSync()
  const t = language.t
  const [mode, setMode] = createSignal<"discover" | "template">("discover")
  const [status] = createSettledResource(
    () => props.ctx,
    async (ctx) => {
      const response = await ctx.sdk.client.v2.train.get()
      if (response.error !== undefined || response.data === undefined) throw new Error(refusalOf(response.error))
      return response.data as TrainStatus
    },
  )
  const [hosts, setHosts] = createSignal<readonly string[]>([])
  const [host, setHost] = createSignal("")
  const [user, setUser] = createSignal("")
  const [password, setPassword] = createSignal("")
  const [found, setFound] = createSignal<{ pipeline: Discovered; entry?: unknown }>()
  const [endpoint, setEndpoint] = createSignal("")
  const [error, setError] = createSignal<string>()
  const [busy, setBusy] = createSignal(false)
  const [templateID, setTemplateID] = createSignal<string>()
  const [target, setTarget] = createSignal<string>()
  const [newModel, setNewModel] = createStore({ url: "", id: "" })
  const [values, setValues] = createStore<Record<string, string>>({})
  const box = useBox(() => props.ctx)

  onMount(() => {
    void props.ctx.sdk.client.v2.train.pipeline.discover({ host: "" }).then((response) => {
      const listed = response.data?.hosts ?? []
      setHosts(listed)
      if (listed.length > 0 && host() === "") setHost(listed[0]!)
    })
  })

  const template = createMemo(() => {
    const all = status()?.templates ?? []
    return all.find((item) => item.id === templateID()) ?? all[0]
  })
  const pickTemplate = (chosen: Template | undefined) => {
    if (chosen === undefined) return
    setTemplateID(chosen.id)
    setValues({ ...chosen.values })
  }

  const NEW_MODEL = "new"
  const modelOptions = (): ModelChoice[] => [{ ref: NEW_MODEL, name: t("settings.pipeline.template.newModel") }, ...props.models]

  const ensureModel = async (url: string, id: string, entry: unknown): Promise<string> => {
    const ref = modelRefFor(url, id)
    if (props.models.some((item) => item.ref === ref)) return ref
    const limit = (entry as { limit?: { context?: number; output?: number } } | undefined)?.limit
    const name = (entry as { name?: unknown } | undefined)?.name
    await serverSync().updateConfig({
      models: {
        [id]: {
          name: typeof name === "string" && name !== "" ? name : id,
          url,
          api: { id, type: "aisdk", package: OPENAI_COMPATIBLE },
          limit: { context: limit?.context ?? DEFAULT_CONTEXT, output: limit?.output ?? DEFAULT_OUTPUT },
        },
      },
    } as never)
    await serverSync().refetchProviders()
    return ref
  }

  const discover = async () => {
    setError(undefined)
    setFound(undefined)
    setBusy(true)
    try {
      const trusted = await letIn(props.ctx, host().trim(), user(), password())
      setPassword("")
      if (!trusted.ok) return setError(t("settings.pipeline.password.refused", { detail: trusted.lines.slice(-2).join(" ") }))
      const response = await props.ctx.sdk.client.v2.train.pipeline.discover({ host: host().trim(), ...(user().trim() === "" ? {} : { user: user().trim() }) })
      if (response.error !== undefined || response.data === undefined) throw new Error(refusalOf(response.error))
      const pipeline = response.data.pipeline
      if (!response.data.ok || pipeline === undefined) return setError(response.data.error ?? t("settings.pipeline.discover.none"))
      setFound({ pipeline, ...(response.data.entry === undefined ? {} : { entry: response.data.entry }) })
      setEndpoint(endpointGuess(pipeline.model, response.data.entry))
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }

  const finish = async (model: string) => {
    showToast({ variant: "success", icon: "circle-check", title: t("settings.pipeline.added", { model }) })
    await box.run(model, "check")
    props.onDone?.()
  }

  const addDiscovered = async () => {
    const discovered = found()
    if (discovered === undefined) return
    setError(undefined)
    setBusy(true)
    try {
      const id = discovered.pipeline.model.slice(discovered.pipeline.model.indexOf("/") + 1)
      const model = endpoint().trim() === "" ? discovered.pipeline.model : await ensureModel(endpoint().trim(), id, discovered.entry)
      const saved = await props.ctx.sdk.client.v2.train.pipeline.save({ model, definition: definitionOf(discovered.pipeline) })
      if (saved.error !== undefined || saved.data === undefined) throw new Error(refusalOf(saved.error))
      if (!saved.data.ok) return setError(saved.data.error ?? "")
      await finish(model)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }

  const addFromTemplate = async (install: boolean) => {
    const chosen = template()
    if (chosen === undefined) return
    setError(undefined)
    setBusy(true)
    try {
      const model = target() ?? (newModel.url.trim() !== "" && newModel.id.trim() !== "" ? await ensureModel(newModel.url.trim(), newModel.id.trim(), undefined) : undefined)
      if (model === undefined) return setError(t("settings.pipeline.template.noModel"))
      const saved = await props.ctx.sdk.client.v2.train.pipeline.template({ template: chosen.id, model, values: { ...values } })
      if (saved.error !== undefined || saved.data === undefined) throw new Error(refusalOf(saved.error))
      if (!saved.data.ok) return setError(saved.data.error ?? "")
      if (install) {
        const trusted = await letIn(props.ctx, values["HOST"] ?? "", undefined, password())
        setPassword("")
        if (!trusted.ok) return setError(t("settings.pipeline.password.refused", { detail: trusted.lines.slice(-2).join(" ") }))
        await box.run(model, "install")
      }
      await finish(model)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }

  const modeButton = (which: "discover" | "template") => (
    <ButtonV2 size="small" variant={mode() === which ? "gold" : "ghost-muted"} data-action={`trainable-${which}`} onClick={() => setMode(which)}>
      {t(`settings.pipeline.mode.${which}`)}
    </ButtonV2>
  )

  return (
    <Dialog size="content">
      <div class="flex w-[min(40rem,calc(100vw-32px))] max-w-full flex-col gap-4 px-7 py-7" data-slot="trainable-model">
        <div class="flex flex-col gap-1 text-center">
          <span class="text-[17px] font-semibold text-v2-text-text-base">{t("settings.models.new.trainable.name")}</span>
          <span class="text-[13px] text-v2-text-text-muted">{t("settings.pipeline.new.description")}</span>
        </div>
        <div class="flex justify-center gap-2">
          {modeButton("discover")}
          {modeButton("template")}
        </div>

        <Show when={mode() === "discover"}>
          <p class="text-[13px] text-v2-text-text-muted">{t("settings.pipeline.discover.description")}</p>
          <div class="flex flex-wrap items-center gap-2">
            <div class="w-[120px] min-w-0">
              <TextInputV2
                appearance="base"
                placeholder="nancy"
                value={user()}
                data-action="trainable-user"
                aria-label={t("settings.pipeline.discover.user")}
                onInput={(event) => setUser(event.currentTarget.value)}
              />
            </div>
            <div class="min-w-[160px] flex-1">
              <TextInputV2
                appearance="base"
                list="trainable-hosts"
                placeholder="spark-0693.local"
                value={host()}
                data-action="trainable-host"
                aria-label={t("settings.pipeline.discover.host")}
                onInput={(event) => setHost(event.currentTarget.value)}
              />
              <datalist id="trainable-hosts">
                <For each={hosts()}>{(name) => <option value={name} />}</For>
              </datalist>
            </div>
            <div class="w-[160px] min-w-0">
              <PasswordField value={password()} onInput={setPassword} action="trainable-password" />
            </div>
            <ButtonV2 size="normal" variant="neutral" data-action="trainable-discover" disabled={busy() || host().trim() === ""} onClick={() => void discover()}>
              {t("settings.pipeline.discover.action")}
            </ButtonV2>
          </div>
          <p class="text-[12px] text-v2-text-text-faint">{t("settings.pipeline.password.detail")}</p>
          <Show when={found()}>
            {(discovered) => (
              <SettingsListV2>
                <SettingsRowV2 title={discovered().pipeline.model} description={discovered().pipeline.about}>
                  <span />
                </SettingsRowV2>
                <SettingsRowV2 title={t("settings.pipeline.endpoint")} description={t("settings.pipeline.endpoint.detail")}>
                  <div class="w-[240px] max-w-full">
                    <TextInputV2
                      appearance="base"
                      value={endpoint()}
                      data-action="trainable-endpoint"
                      aria-label={t("settings.pipeline.endpoint")}
                      onInput={(event) => setEndpoint(event.currentTarget.value)}
                    />
                  </div>
                </SettingsRowV2>
              </SettingsListV2>
            )}
          </Show>
          <div class="flex justify-end">
            <ButtonV2 size="normal" variant="gold" data-action="trainable-add-discovered" disabled={busy() || found() === undefined} onClick={() => void addDiscovered()}>
              {t("settings.pipeline.add")}
            </ButtonV2>
          </div>
        </Show>

        <Show when={mode() === "template"}>
          <Show when={template()}>
            {(chosen) => {
              if (Object.keys(values).length === 0) setValues({ ...chosen().values })
              return (
                <>
                  <SettingsListV2>
                    <SettingsRowV2 title={t("settings.pipeline.template")} description={chosen().about} info={chosen().setup}>
                      <SelectV2<Template>
                        appearance="inline"
                        aria-label={t("settings.pipeline.template")}
                        options={[...(status()?.templates ?? [])]}
                        current={chosen()}
                        value={(item) => item.id}
                        label={(item) => item.title}
                        placement="bottom-end"
                        gutter={6}
                        onSelect={(item) => pickTemplate(item ?? undefined)}
                      />
                    </SettingsRowV2>
                    <SettingsRowV2 title={t("settings.pipeline.template.model")} description={t("settings.pipeline.template.model.detail")}>
                      <SelectV2<ModelChoice>
                        appearance="inline"
                        aria-label={t("settings.pipeline.template.model")}
                        options={modelOptions()}
                        current={modelOptions().find((item) => item.ref === (target() ?? NEW_MODEL))}
                        value={(item) => item.ref}
                        label={(item) => item.name}
                        placement="bottom-end"
                        gutter={6}
                        onSelect={(item) => setTarget(item === null || item.ref === NEW_MODEL ? undefined : item.ref)}
                      />
                    </SettingsRowV2>
                    <Show when={target() === undefined}>
                      <SettingsRowV2 title={t("settings.pipeline.endpoint")} description={t("settings.pipeline.template.newModel.detail")}>
                        <div class="flex w-[260px] max-w-full flex-col gap-2">
                          <TextInputV2
                            appearance="base"
                            placeholder="http://192.168.1.105:8010/v1"
                            value={newModel.url}
                            data-action="trainable-new-url"
                            aria-label={t("settings.pipeline.endpoint")}
                            onInput={(event) => setNewModel("url", event.currentTarget.value)}
                          />
                          <TextInputV2
                            appearance="base"
                            placeholder="qwen3.8-27b-heretic"
                            value={newModel.id}
                            data-action="trainable-new-id"
                            aria-label={t("settings.pipeline.template.modelID")}
                            onInput={(event) => setNewModel("id", event.currentTarget.value)}
                          />
                        </div>
                      </SettingsRowV2>
                    </Show>
                  </SettingsListV2>
                  <span class="text-[12px] font-medium text-v2-text-text-faint">{t("settings.pipeline.values")}</span>
                  <ValuesEditor values={values} onChange={(key, value) => setValues(key, value)} />
                  <SettingsListV2>
                    <SettingsRowV2 title={t("settings.pipeline.password")} description={t("settings.pipeline.password.detail")}>
                      <div class="w-[200px] max-w-full">
                        <PasswordField value={password()} onInput={setPassword} action="trainable-template-password" />
                      </div>
                    </SettingsRowV2>
                  </SettingsListV2>
                  <div class="flex flex-wrap justify-end gap-2">
                    <ButtonV2 size="normal" variant="neutral" data-action="trainable-add-template" disabled={busy()} onClick={() => void addFromTemplate(false)}>
                      {t("settings.pipeline.add")}
                    </ButtonV2>
                    <ButtonV2 size="normal" variant="gold" data-action="trainable-add-install" disabled={busy()} onClick={() => void addFromTemplate(true)}>
                      {t("settings.pipeline.addInstall")}
                    </ButtonV2>
                  </div>
                </>
              )
            }}
          </Show>
        </Show>

        <Show when={error()}>
          <p class="text-[13px] text-v2-state-fg-danger select-text" data-slot="trainable-error">{error()}</p>
        </Show>
        <BoxOutput lines={box.lines()} />
        <div class="flex justify-end">
          <ButtonV2 size="normal" variant="ghost-muted" onClick={() => dialog.close()}>
            {t("common.close")}
          </ButtonV2>
        </div>
      </div>
    </Dialog>
  )
}

type BoxAdapter = {
  readonly name: string
  readonly served?: string
  readonly trained?: number
  readonly mb?: number
  readonly agent?: string
  readonly agentName?: string
  readonly role: "live" | "candidate" | "earlier" | "unknown"
}

const PipelineAdapters: Component<{ ctx: ServerCtx; model: string; busy: boolean; onChanged?: () => void }> = (props) => {
  const language = useLanguage()
  const confirm = useConfirm()
  const t = language.t
  const [deleting, setDeleting] = createSignal<string>()
  const [saving, setSaving] = createSignal<string>()
  const [open, setOpen] = createSignal(false)
  const server = useServer()
  const [listed, listedActions] = createSettledResource(
    () => (open() ? props.ctx : undefined),
    async (ctx): Promise<{ readonly adapters: readonly BoxAdapter[] } | { readonly error: string }> => {
      const response = await ctx.sdk.client.v2.train.pipeline.adapters({ model: props.model })
      if (response.error !== undefined || response.data === undefined) return { error: refusalOf(response.error) }
      if (!response.data.ok) return { error: response.data.error ?? t("settings.pipeline.adapters.failed") }
      return { adapters: (response.data.adapters ?? []) as readonly BoxAdapter[] }
    },
  )
  const adapters = () => {
    const value = listed()
    return value !== undefined && "adapters" in value ? value.adapters : []
  }
  const failure = () => {
    const value = listed()
    return value !== undefined && "error" in value ? value.error : undefined
  }
  const describe = (adapter: BoxAdapter) =>
    [
      adapter.role === "unknown"
        ? t("settings.pipeline.adapters.role.unknown")
        : t(`settings.pipeline.adapters.role.${adapter.role}`, { name: adapter.agentName ?? adapter.agent ?? "" }),
      adapter.served === undefined ? t("settings.pipeline.adapters.notServed") : t("settings.pipeline.adapters.served", { model: adapter.served }),
      adapter.trained === undefined ? undefined : new Date(adapter.trained).toLocaleString(),
      adapter.mb === undefined ? undefined : `${adapter.mb} MB`,
    ]
      .filter((part) => part !== undefined)
      .join(" · ")
  const download = async (adapter: BoxAdapter) => {
    const http = server.current?.http
    if (http === undefined) return
    setSaving(adapter.name)
    try {
      const archive = await instanceFetchResponse(
        http,
        { route: "api/train/pipeline/pack", query: { model: props.model, adapter: adapter.name }, timeoutMs: 60 * 60_000 },
        async (response) => {
          const blob = await response.blob()
          if (blob.size === 0) throw new Error(t("settings.pipeline.adapters.save.empty"))
          return blob
        },
      )
      saveFile(`${adapter.name}.tar`, archive, "application/x-tar")
      showToast({ variant: "success", icon: "circle-check", title: t("settings.pipeline.adapters.saved", { adapter: adapter.name, file: `${adapter.name}.tar` }) })
    } catch (error) {
      showToast({ variant: "error", title: t("settings.pipeline.adapters.save.failed"), description: error instanceof Error ? error.message : String(error) })
    } finally {
      setSaving(undefined)
    }
  }
  const forget = async (adapter: BoxAdapter) => {
    const yes = await confirm({
      title: t("settings.pipeline.adapters.delete.title", { adapter: adapter.name }),
      description:
        adapter.served === undefined
          ? t("settings.pipeline.adapters.delete.description")
          : t("settings.pipeline.adapters.delete.served", { model: adapter.served }),
      confirmLabel: t("settings.pipeline.adapters.delete"),
      destructive: true,
    })
    if (!yes) return
    setDeleting(adapter.name)
    try {
      const response = await props.ctx.sdk.client.v2.train.pipeline.forget({ model: props.model, adapter: adapter.name })
      if (response.error !== undefined || response.data === undefined || !response.data.ok)
        showToast({ variant: "error", title: t("settings.pipeline.adapters.delete.failed"), description: response.data?.error ?? refusalOf(response.error) })
      else showToast({ variant: "success", icon: "circle-check", title: response.data.message ?? t("settings.pipeline.adapters.deleted") })
      props.onChanged?.()
      await listedActions.refetch()
    } finally {
      setDeleting(undefined)
    }
  }
  return (
    <details class="flex flex-col gap-2" data-slot="pipeline-adapters" open={open()} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary class="cursor-pointer text-[12px] font-medium text-v2-text-text-faint" data-action="pipeline-adapters-fold">
        <span class="inline-flex items-center gap-1.5">
          {t("settings.pipeline.adapters")}
          <SettingsExplainV2 label={t("settings.pipeline.adapters")}>
            <p>{t("settings.pipeline.adapters.keep")}</p>
          </SettingsExplainV2>
        </span>
      </summary>
      <div class="mt-2 flex items-start justify-end gap-2">
        <ButtonV2 size="small" variant="ghost-muted" data-action="pipeline-adapters-refresh" disabled={listed.loading} onClick={() => void listedActions.refetch()}>
          {t("settings.pipeline.adapters.refresh")}
        </ButtonV2>
      </div>
      <Show
        when={listed() !== undefined}
        fallback={
          <p class="text-[13px] text-v2-text-text-muted">{listed.failed ? t("settings.pipeline.adapters.failed") : t("settings.pipeline.adapters.loading")}</p>
        }
      >
        <Show when={failure() === undefined} fallback={<p class="text-[13px] text-v2-state-fg-danger whitespace-pre-wrap select-text">{failure()}</p>}>
          <Show when={adapters().length > 0} fallback={<p class="text-[13px] text-v2-text-text-muted">{t("settings.pipeline.adapters.none")}</p>}>
            <SettingsListV2>
              <For each={adapters()}>
                {(adapter) => (
                  <SettingsRowV2 title={<span class="select-text" data-slot="pipeline-adapter" data-adapter={adapter.name}>{adapter.name}</span>} description={describe(adapter)}>
                    <div class="flex items-center gap-2">
                    <ButtonV2
                      size="small"
                      variant="neutral"
                      data-action="pipeline-adapter-save"
                      data-adapter={adapter.name}
                      disabled={saving() !== undefined}
                      onClick={() => void download(adapter)}
                    >
                      {saving() === adapter.name ? t("settings.pipeline.adapters.saving") : t("settings.pipeline.adapters.save")}
                    </ButtonV2>
                    <ButtonV2
                      size="small"
                      variant="neutral"
                      data-action="pipeline-adapter-delete"
                      data-adapter={adapter.name}
                      disabled={props.busy || deleting() !== undefined || adapter.role === "live" || adapter.role === "candidate" || adapter.served !== undefined}
                      title={
                        adapter.served !== undefined
                          ? t("settings.pipeline.adapters.delete.served.held", { model: adapter.served })
                          : adapter.role === "live" || adapter.role === "candidate"
                            ? t("settings.pipeline.adapters.delete.held")
                            : undefined
                      }
                      onClick={() => void forget(adapter)}
                    >
                      {deleting() === adapter.name ? t("settings.pipeline.adapters.deleting") : t("settings.pipeline.adapters.delete")}
                    </ButtonV2>
                    </div>
                  </SettingsRowV2>
                )}
              </For>
            </SettingsListV2>
          </Show>
        </Show>
      </Show>
    </details>
  )
}

export const DialogPipeline: Component<{ ctx: ServerCtx; model: string; modelName: string; onChanged?: () => void }> = (props) => {
  const language = useLanguage()
  const dialog = useDialog()
  const confirm = useConfirm()
  const t = language.t
  const [status, statusActions] = createSettledResource(
    () => props.ctx,
    async (ctx) => {
      const response = await ctx.sdk.client.v2.train.get()
      if (response.error !== undefined || response.data === undefined) throw new Error(refusalOf(response.error))
      return response.data as TrainStatus
    },
  )
  const pipeline = () => status()?.pipelines.find((item) => item.model === props.model)
  const users = () => (status()?.plans ?? []).filter((plan) => plan.model === props.model)
  const box = useBox(() => props.ctx)
  const [values, setValues] = createStore<Record<string, string>>({})
  const [stepsText, setStepsText] = createSignal<string>()
  const [password, setPassword] = createSignal("")
  const [lettingIn, setLettingIn] = createSignal(false)
  const [contextText, setContextText] = createSignal<string>()
  const servedContext = () => Number(values["CONTEXT"] ?? pipeline()?.values["CONTEXT"])
  const pickedContext = () => {
    const typed = contextText()
    return typed === undefined ? servedContext() : parseTokenCount(typed)
  }
  const restartWithContext = async () => {
    const current = pipeline()
    const context = pickedContext()
    if (current === undefined || context === undefined || !Number.isSafeInteger(context) || context < 4096) return
    const yes = await confirm({
      title: t("settings.pipeline.context.restart.title", { context: formatTokenCount(context) }),
      description: t("settings.pipeline.context.restart.description", {
        names: users().map((plan) => plan.agentName).join(", ") || t("settings.pipeline.users.none"),
      }),
      confirmLabel: t("settings.pipeline.context.restart"),
    })
    if (!yes) return
    setValues("CONTEXT", String(context))
    const saved = await props.ctx.sdk.client.v2.train.pipeline.save({
      model: props.model,
      definition: definitionOf({ ...current, values: { ...current.values, ...values, CONTEXT: String(context) } }),
    })
    if (saved.error !== undefined || saved.data === undefined || !saved.data.ok)
      return showToast({ variant: "error", title: t("settings.pipeline.saveFailed"), description: saved.data?.error ?? refusalOf(saved.error) })
    setContextText(undefined)
    if (current.steps["install"] !== undefined && !(await box.run(props.model, "install"))) return
    await box.run(props.model, "serve")
    void statusActions.refetch()
    props.onChanged?.()
  }
  const letNovaClawIn = async () => {
    setLettingIn(true)
    try {
      const trusted = await letIn(props.ctx, values["HOST"] ?? pipeline()?.values["HOST"] ?? "", undefined, password())
      setPassword("")
      showToast(
        trusted.ok
          ? { variant: "success", icon: "circle-check", title: t("settings.pipeline.password.done") }
          : { variant: "error", title: t("settings.pipeline.password.refused", { detail: trusted.lines.slice(-2).join(" ") }) },
      )
    } finally {
      setLettingIn(false)
    }
  }
  const [dirty, setDirty] = createSignal(false)

  const act = async (step: BoxStep | "check") => {
    if (step === "stop" && users().length > 0) {
      const yes = await confirm({
        title: t("settings.pipeline.stop.title"),
        description: t("settings.pipeline.stop.description", { names: users().map((plan) => plan.agentName).join(", ") }),
        confirmLabel: t("settings.pipeline.stop"),
        destructive: true,
      })
      if (!yes) return
    }
    await box.run(props.model, step)
    void statusActions.refetch()
    props.onChanged?.()
  }

  const save = async () => {
    const current = pipeline()
    if (current === undefined) return
    let steps = current.steps
    try {
      if (stepsText() !== undefined) steps = JSON.parse(stepsText()!) as Record<string, string>
    } catch {
      return showToast({ variant: "error", title: t("settings.pipeline.steps.notJson") })
    }
    const response = await props.ctx.sdk.client.v2.train.pipeline.save({
      model: props.model,
      definition: definitionOf({ ...current, steps, values: { ...current.values, ...values } }),
    })
    if (response.error !== undefined || response.data === undefined || !response.data.ok)
      return showToast({ variant: "error", title: t("settings.pipeline.saveFailed"), description: response.data?.error ?? refusalOf(response.error) })
    setDirty(false)
    showToast({ variant: "success", icon: "circle-check", title: t("settings.pipeline.saved") })
    void statusActions.refetch()
  }

  const remove = async () => {
    const yes = await confirm({
      title: t("settings.pipeline.remove.title", { model: props.modelName }),
      description: t("settings.pipeline.remove.description"),
      confirmLabel: t("settings.pipeline.remove"),
      destructive: true,
    })
    if (!yes) return
    const response = await props.ctx.sdk.client.v2.train.pipeline.remove({ model: props.model })
    if (response.error !== undefined || response.data === undefined || !response.data.ok)
      return showToast({ variant: "error", title: t("settings.pipeline.removeFailed"), description: response.data?.error ?? refusalOf(response.error) })
    props.onChanged?.()
    dialog.close()
  }

  const askNova = async () => {
    const response = await props.ctx.sdk.client.v2.train.pipeline.setup({ model: props.model })
    if (response.error !== undefined || response.data === undefined || !response.data.ok)
      return showToast({ variant: "error", title: t("settings.train.toast.failed"), description: response.data?.error ?? refusalOf(response.error) })
    showToast({ variant: "success", icon: "circle-check", title: t("officer.train.nova.asked") })
  }

  return (
    <Dialog size="content">
      <div class="flex w-[min(40rem,calc(100vw-32px))] max-w-full flex-col gap-4 px-7 py-7" data-slot="pipeline-dialog" data-model={props.model}>
        <div class="flex flex-col gap-1 text-center">
          <span class="text-[17px] font-semibold text-v2-text-text-base">{t("settings.pipeline.title", { model: props.modelName })}</span>
          <span class="text-[13px] text-v2-text-text-muted">{pipeline()?.about}</span>
        </div>
        <Show when={pipeline()} fallback={<p>{t("common.loading")}</p>}>
          {(current) => {
            if (Object.keys(values).length === 0) setValues({ ...current().values })
            return (
              <>
                <SettingsListV2>
                  <SettingsRowV2
                    title={
                      <span class="inline-flex items-center gap-1.5" data-slot="pipeline-health">
                        <span class={`shrink-0 size-1.5 rounded-full ${healthDot(current())}`} />
                        {t(healthKey(current()))}
                      </span>
                    }
                    description={
                      <span class="whitespace-pre-wrap select-text">
                        {current().health === undefined
                          ? t("settings.pipeline.health.neverDetail")
                          : `${new Date(current().health!.checked).toLocaleString()}\n${current().health!.detail}`}
                      </span>
                    }
                    info={current().setup}
                  >
                    <ButtonV2 size="small" variant="neutral" data-action="pipeline-check" disabled={box.busy()} onClick={() => void act("check")}>
                      {t("settings.pipeline.check")}
                    </ButtonV2>
                  </SettingsRowV2>
                  <SettingsRowV2 title={t("settings.pipeline.users")} description={users().map((plan) => plan.agentName).join(", ") || t("settings.pipeline.users.none")}>
                    <span />
                  </SettingsRowV2>
                  <SettingsRowV2 title={t("settings.pipeline.box")} description={t("settings.pipeline.box.detail")}>
                    <div class="flex flex-wrap justify-end gap-2">
                      <ButtonV2 size="small" variant="neutral" data-action="pipeline-install" disabled={box.busy() || current().steps["install"] === undefined} onClick={() => void act("install")}>
                        {t("settings.pipeline.install")}
                      </ButtonV2>
                      <ButtonV2 size="small" variant="neutral" data-action="pipeline-stop" disabled={box.busy() || current().steps["stop"] === undefined} onClick={() => void act("stop")}>
                        {t("settings.pipeline.stop")}
                      </ButtonV2>
                      <ButtonV2 size="small" variant="neutral" data-action="pipeline-serve" disabled={box.busy() || current().steps["serve"] === undefined} onClick={() => void act("serve")}>
                        {t("settings.pipeline.serve")}
                      </ButtonV2>
                    </div>
                  </SettingsRowV2>
                  <SettingsRowV2
                    title={t("settings.pipeline.context")}
                    description={
                      pickedContext() === undefined
                        ? t("settings.pipeline.context.invalid")
                        : t("settings.pipeline.context.detail", {
                            context: formatTokenCount(pickedContext()!),
                            gb: String(servingGb({ ...current().values, ...values }, pickedContext()!) ?? "?"),
                          })
                    }
                    info={language.t("settings.pipeline.context.more")}
                  >
                    <div class="flex flex-wrap items-center justify-end gap-2" data-slot="pipeline-context">
                      <For each={CONTEXT_CHOICES}>
                        {(choice) => (
                          <ButtonV2
                            size="small"
                            variant={pickedContext() === choice ? "gold" : "ghost-muted"}
                            data-action="pipeline-context-choice"
                            onClick={() => setContextText(formatTokenCount(choice))}
                          >
                            {formatTokenCount(choice)}
                          </ButtonV2>
                        )}
                      </For>
                      <div class="w-[84px]">
                        <TextInputV2
                          appearance="base"
                          value={contextText() ?? (Number.isFinite(servedContext()) ? formatTokenCount(servedContext()) : "")}
                          placeholder="256K"
                          spellcheck={false}
                          data-action="pipeline-context"
                          aria-label={t("settings.pipeline.context")}
                          onInput={(event) => setContextText(event.currentTarget.value)}
                        />
                      </div>
                      <ButtonV2
                        size="small"
                        variant="neutral"
                        data-action="pipeline-context-restart"
                        disabled={box.busy() || pickedContext() === undefined || current().steps["serve"] === undefined}
                        onClick={() => void restartWithContext()}
                      >
                        {t("settings.pipeline.context.restart")}
                      </ButtonV2>
                    </div>
                  </SettingsRowV2>
                  <SettingsRowV2 title={t("settings.pipeline.password.letIn")} description={t("settings.pipeline.password.detail")}>
                    <div class="flex items-center gap-2">
                      <div class="w-[160px] max-w-full">
                        <PasswordField value={password()} onInput={setPassword} action="pipeline-password" />
                      </div>
                      <ButtonV2 size="small" variant="neutral" data-action="pipeline-let-in" disabled={lettingIn() || password() === ""} onClick={() => void letNovaClawIn()}>
                        {t("settings.pipeline.password.action")}
                      </ButtonV2>
                    </div>
                  </SettingsRowV2>
                  <SettingsRowV2 title={t("settings.pipeline.nova")} description={t("settings.pipeline.nova.detail")}>
                    <ButtonV2 size="small" variant="neutral" data-action="pipeline-ask-nova" onClick={() => void askNova()}>
                      {t("officer.train.nova.ask")}
                    </ButtonV2>
                  </SettingsRowV2>
                </SettingsListV2>
                <BoxOutput lines={box.lines()} />
                <PipelineAdapters
                  ctx={props.ctx}
                  model={props.model}
                  busy={box.busy()}
                  onChanged={() => {
                    void statusActions.refetch()
                    props.onChanged?.()
                  }}
                />
                <span class="text-[12px] font-medium text-v2-text-text-faint">{t("settings.pipeline.values")}</span>
                <ValuesEditor
                  values={values}
                  onChange={(key, value) => {
                    setValues(key, value)
                    setDirty(true)
                  }}
                />
                <RequiresLevel min="developer">
                  <details>
                    <summary class="cursor-pointer text-[13px] text-v2-text-text-muted">{t("settings.pipeline.steps")}</summary>
                    <TextareaV2
                      class="settings-v2-textarea mt-2"
                      rows={10}
                      spellcheck={false}
                      value={stepsText() ?? JSON.stringify(current().steps, null, 2)}
                      data-action="pipeline-steps"
                      onInput={(event) => {
                        setStepsText(event.currentTarget.value)
                        setDirty(true)
                      }}
                    />
                  </details>
                </RequiresLevel>
                <div class="flex flex-wrap justify-between gap-2">
                  <ButtonV2 size="normal" variant="ghost-muted" data-action="pipeline-remove" onClick={() => void remove()}>
                    {t("settings.pipeline.remove")}
                  </ButtonV2>
                  <div class="flex gap-2">
                    <ButtonV2 size="normal" variant="ghost-muted" onClick={() => dialog.close()}>
                      {t("common.close")}
                    </ButtonV2>
                    <ButtonV2 size="normal" variant="gold" data-action="pipeline-save" disabled={!dirty()} onClick={() => void save()}>
                      {t("settings.pipeline.save")}
                    </ButtonV2>
                  </div>
                </div>
              </>
            )
          }}
        </Show>
      </div>
    </Dialog>
  )
}
