import { type Component, Index, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { SelectV2 } from "@novaclaw/ui/v2/select-v2"
import { Switch } from "@novaclaw/ui/v2/switch-v2"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import type { V2TrainGetResponse, V2TrainRunGetResponse, V2TrainRunsGetResponse } from "@novaclaw/sdk/v2/client"
import { useDialog } from "@novaclaw/ui/context/dialog"
import { useConfirm } from "@/components/dialog-confirm"
import { useDirectoryPicker } from "@/components/directory-picker"
import { useServerSDK } from "@/context/server-sdk"
import { RequiresLevel } from "@/context/expertise"
import { useGlobal } from "@/context/global"
import { useLanguage, type TranslationKey } from "@/context/language"
import { useServer } from "@/context/server"
import { createSettledResource } from "@/utils/settled-resource"
import { JSON_FILE, saveFile } from "@/utils/save-file"
import { showToast } from "@/utils/toast"
import { DialogDataset, type DatasetClient, type DatasetDocument } from "./dialog-dataset"
import { LoraLevers } from "./dialog-lora"
import { RunsOnRow } from "./runs-on"
import { canContinue, finishedRuns, lossText, runDetailParts } from "./train-runs"
import { SettingsListV2 } from "./parts/list"
import { SettingsNumberFieldV2 } from "./parts/number-field"
import { SettingsRowV2 } from "./parts/row"

type TrainStatus = V2TrainGetResponse
type TrainRun = NonNullable<TrainStatus["active"]>
type TrainRunDetail = NonNullable<V2TrainRunGetResponse["run"]>
type Pipeline = TrainStatus["pipelines"][number]

const ACTIVE_POLL_MS = 3_000
const IDLE_POLL_MS = 30_000
const LOG_TAIL_CHARS = 6_000
export const LAUNCH_GRACE_MS = 30_000

export const RUN_STATE_KEY: Record<TrainRun["state"], TranslationKey> = {
  queued: "settings.train.state.queued",
  running: "settings.train.state.running",
  succeeded: "settings.train.state.succeeded",
  failed: "settings.train.state.failed",
  cancelled: "settings.train.state.cancelled",
}

const RUN_STATE_DOT: Record<TrainRun["state"], string> = {
  queued: "bg-v2-icon-icon-muted",
  running: "bg-v2-icon-icon-accent",
  succeeded: "bg-v2-state-fg-success",
  failed: "bg-v2-state-fg-warning",
  cancelled: "bg-v2-icon-icon-muted",
}

export const RUN_KIND_KEY: Record<TrainRun["kind"], TranslationKey> = {
  priming: "settings.train.kind.priming",
  nightly: "settings.train.kind.nightly",
  continue: "settings.train.kind.continue",
  restore: "settings.train.kind.restore",
  bake: "settings.train.kind.bake",
  write: "settings.train.kind.write",
  test: "settings.train.kind.test",
  import: "settings.train.kind.import",
}

export const healthDot = (pipeline: Pipeline | undefined) =>
  pipeline?.health === undefined ? "bg-v2-icon-icon-muted" : pipeline.health.alive ? "bg-v2-state-fg-success" : "bg-v2-state-fg-warning"

export const healthKey = (pipeline: Pipeline | undefined): TranslationKey =>
  pipeline?.health === undefined ? "settings.pipeline.health.never" : pipeline.health.alive ? "settings.pipeline.health.ready" : "settings.pipeline.health.dead"

const refusalOf = (error: unknown) => (error as { message?: string } | undefined)?.message ?? String(error)

export const OfficerTrain: Component<{
  agentID: string
  name: () => string | undefined
  model: () => string | undefined
  onChanged?: () => void
}> = (props) => {
  const language = useLanguage()
  const global = useGlobal()
  const server = useServer()
  const confirm = useConfirm()
  const pickDirectory = useDirectoryPicker()
  const dialog = useDialog()
  const sdk = useServerSDK()
  const ctx = createMemo(() => {
    const connection = server.current ?? global.servers.list()[0]
    return connection ? global.ensureServerCtx(connection) : undefined
  })
  const agentName = () => props.name()?.trim() || props.agentID
  const [status, statusActions] = createSettledResource(ctx, async (current) => {
    const response = await current.sdk.client.v2.train.get()
    if (response.error !== undefined || response.data === undefined) throw new Error(refusalOf(response.error))
    return response.data as TrainStatus
  })
  const [runs, runsActions] = createSettledResource(ctx, async (current) => {
    const response = await current.sdk.client.v2.train.runs.get({ agentID: props.agentID })
    if (response.error !== undefined || response.data === undefined) throw new Error(refusalOf(response.error))
    return (response.data as V2TrainRunsGetResponse).runs
  })
  const plan = () => status()?.plans.find((item) => item.agent === props.agentID)
  const active = () => {
    const run = status()?.active
    return run?.agent === props.agentID ? run : undefined
  }
  const busyElsewhere = () => status()?.active !== undefined && active() === undefined
  const ownRunOpen = () => (runs() ?? []).some((run) => run.state === "queued" || run.state === "running")
  const pipelines = () => status()?.pipelines ?? []
  const [picked, setPicked] = createSignal<string | undefined>()
  const chosenModel = () => {
    const models = pipelines().map((item) => item.model)
    const preferred = [picked(), plan()?.model, props.model()].find((model) => model !== undefined && models.includes(model))
    return preferred ?? models[0]
  }
  const chosen = () => pipelines().find((item) => item.model === chosenModel())
  const testable = () => chosen()?.steps["test"] !== undefined
  const lastScore = (target: string | undefined) =>
    target === undefined
      ? undefined
      : (runs() ?? []).find(
          (run) => run.kind === "test" && run.state === "succeeded" && run.model === chosenModel() && run.testTarget === target && run.score !== undefined,
        )
  const scoreLabel = (run: { score?: number; scoreOf?: number; benchmark?: string }) =>
    language.t("settings.train.test.score", { score: run.score ?? 0, of: run.scoreOf ?? 0, benchmark: run.benchmark ?? "" })
  const [busy, setBusy] = createSignal(false)
  const [launching, setLaunching] = createSignal(false)
  const inFlight = () => launching() || active() !== undefined || ownRunOpen()
  const cannotStart = () => inFlight() || busy() || busyElsewhere() || status() === undefined
  const [clock, setClock] = createSignal(Date.now())
  onMount(() => {
    const ticker = setInterval(() => setClock(Date.now()), 1_000)
    onCleanup(() => clearInterval(ticker))
  })
  const elapsedSince = (started: number) => {
    const seconds = Math.max(0, Math.floor((clock() - started) / 1_000))
    const hours = Math.floor(seconds / 3_600)
    const minutes = Math.floor((seconds % 3_600) / 60)
    if (hours > 0) return `${hours} h ${String(minutes).padStart(2, "0")} min`
    if (minutes > 0) return `${minutes} min ${String(seconds % 60).padStart(2, "0")} s`
    return `${seconds} s`
  }
  let knownRuns = new Set<string>()
  createEffect(() => {
    if (!launching()) return
    if (active() !== undefined || (runs() ?? []).some((run) => !knownRuns.has(run.id))) setLaunching(false)
  })
  let watchedRun: string | undefined
  const toldFailed = new Set<string>()
  createEffect(() => {
    const running = active()?.id
    if (running !== undefined) {
      watchedRun = running
      return
    }
    const ended = watchedRun === undefined ? undefined : (runs() ?? []).find((run) => run.id === watchedRun)
    if (ended === undefined || ended.state === "running" || ended.state === "queued") return
    watchedRun = undefined
    if (ended.state !== "failed" || toldFailed.has(ended.id)) return
    toldFailed.add(ended.id)
    showToast({
      variant: "error",
      title: language.t("settings.train.toast.runFailed", { name: agentName() }),
      description: ended.message ?? "",
    })
  })
  const [logOpen, setLogOpen] = createSignal(false)
  const [detail, detailActions] = createSettledResource(
    () => {
      const current = ctx()
      const runID = active()?.id
      return current && runID && logOpen() ? { current, runID } : undefined
    },
    async ({ current, runID }) => {
      const response = await current.sdk.client.v2.train.run.get({ runID })
      if (response.error !== undefined) throw new Error(refusalOf(response.error))
      return (response.data?.run ?? undefined) as TrainRunDetail | undefined
    },
  )

  let lastPoll = 0
  onMount(() => {
    const timer = setInterval(() => {
      const now = Date.now()
      if (!inFlight() && now - lastPoll < IDLE_POLL_MS) return
      lastPoll = now
      void statusActions.refetch()
      void runsActions.refetch()
      if (logOpen() && active() !== undefined) void detailActions.refetch()
    }, ACTIVE_POLL_MS)
    onCleanup(() => clearInterval(timer))
  })

  const failed = (error: unknown) =>
    showToast({ variant: "error", title: language.t("settings.train.toast.failed"), description: error instanceof Error ? error.message : String(error) })
  const refused = (reason: string) => showToast({ variant: "error", title: language.t("settings.train.toast.refused"), description: reason })

  const [boxAsked, setBoxAsked] = createSignal(0)
  const askBoxAgain = () => setBoxAsked((count) => count + 1)
  const history = () => finishedRuns(runs())

  const refresh = () => {
    void statusActions.refetch()
    void runsActions.refetch()
  }

  const askNova = async (model: string | undefined) => {
    const current = ctx()
    if (current === undefined) return
    const response = await current.sdk.client.v2.train.pipeline.setup({ ...(model === undefined ? {} : { model }), agent: props.agentID })
    if (response.error !== undefined || response.data === undefined) throw new Error(refusalOf(response.error))
    if (!response.data.ok) return refused(response.data.error ?? "")
    showToast({ variant: "success", icon: "circle-check", title: language.t("officer.train.nova.asked") })
  }

  const offerNova = async (model: string | undefined, why: string) => {
    const yes = await confirm({
      title: language.t(model === undefined ? "officer.train.nova.none.title" : "officer.train.nova.dead.title"),
      description: why,
      confirmLabel: language.t("officer.train.nova.ask"),
    })
    if (yes) await askNova(model)
  }

  const train = async () => {
    if (inFlight()) return
    const replacing = plan()?.adapter
    if (replacing !== undefined) {
      const yes = await confirm({
        title: language.t("officer.train.again.title", { name: agentName() }),
        description: language.t("officer.train.again.description", { name: agentName(), adapter: replacing }),
        confirmLabel: language.t("officer.train.now.action"),
      })
      if (!yes) return
    }
    knownRuns = new Set((runs() ?? []).map((run) => run.id))
    setLaunching(true)
    let started = false
    const current = ctx()
    const model = chosenModel()
    try {
      if (current === undefined) return
      if (model === undefined) {
        setLaunching(false)
        return await offerNova(undefined, language.t("officer.train.nova.none.description", { name: agentName() }))
      }
      if (plan()?.model !== model) {
        const planned = await current.sdk.client.v2.train.plan.set({ agentID: props.agentID, model })
        if (planned.error !== undefined || planned.data === undefined) throw new Error(refusalOf(planned.error))
        if (!planned.data.ok) return refused(planned.data.error ?? "")
      }
      const checked = await current.sdk.client.v2.train.pipeline.check({ model })
      if (checked.error !== undefined) throw new Error(refusalOf(checked.error))
      void statusActions.refetch()
      const health = checked.data?.health
      if (health === undefined || !health.alive) {
        setLaunching(false)
        return await offerNova(model, language.t("officer.train.nova.dead.description", { model, detail: health?.detail ?? "" }))
      }
      const begun = await current.sdk.client.v2.train.run.start({ agent: props.agentID, kind: plan()?.adapter === undefined ? "priming" : "nightly" })
      if (begun.error !== undefined || begun.data === undefined) throw new Error(refusalOf(begun.error))
      if (begun.data.refused !== undefined) return refused(begun.data.refused)
      started = true
      showToast({ variant: "success", icon: "circle-check", title: language.t("officer.train.started", { name: agentName() }) })
    } catch (error) {
      failed(error)
    } finally {
      if (started) setTimeout(() => setLaunching(false), LAUNCH_GRACE_MS)
      else setLaunching(false)
      refresh()
      askBoxAgain()
      props.onChanged?.()
    }
  }

  const test = async () => {
    if (inFlight()) return
    const current = ctx()
    if (current === undefined) return
    setLaunching(true)
    let started = false
    try {
      const begun = await current.sdk.client.v2.train.run.start({ agent: props.agentID, kind: "test" })
      if (begun.error !== undefined || begun.data === undefined) throw new Error(refusalOf(begun.error))
      if (begun.data.refused !== undefined) return refused(begun.data.refused)
      started = true
      showToast({ variant: "success", icon: "circle-check", title: language.t("settings.train.test.started", { name: agentName() }) })
    } catch (error) {
      failed(error)
    } finally {
      if (started) setTimeout(() => setLaunching(false), LAUNCH_GRACE_MS)
      else setLaunching(false)
      refresh()
    }
  }

  const clearLoras = async () => {
    const yes = await confirm({
      title: language.t("officer.train.clear.title", { name: agentName() }),
      description: language.t("officer.train.clear.description", { name: agentName(), model: plan()?.model ?? "" }),
      confirmLabel: language.t("officer.train.clear.action"),
      destructive: true,
    })
    if (!yes) return
    setBusy(true)
    try {
      const response = await ctx()?.sdk.client.v2.train.lora.lever({ agentID: props.agentID, lever: { kind: "clear" } })
      if (response === undefined) return
      if (response.error !== undefined || response.data === undefined) throw new Error(refusalOf(response.error))
      if (!response.data.ok) return refused(response.data.error ?? "")
      showToast({ variant: "success", icon: "circle-check", title: response.data.message ?? language.t("settings.lora.done") })
    } catch (error) {
      failed(error)
    } finally {
      setBusy(false)
      refresh()
      askBoxAgain()
      props.onChanged?.()
    }
  }

  const check = () => {
    const current = ctx()
    const model = chosenModel()
    if (current === undefined || model === undefined) return
    setBusy(true)
    void current.sdk.client.v2.train.pipeline
      .check({ model })
      .then((response) => {
        if (response.error !== undefined) throw new Error(refusalOf(response.error))
        askBoxAgain()
        return statusActions.refetch()
      })
      .catch(failed)
      .finally(() => setBusy(false))
  }

  const continueRun = async (from: { readonly adapter?: string }, epochs: number) => {
    const current = ctx()
    if (current === undefined || from.adapter === undefined) return
    setBusy(true)
    try {
      const begun = await current.sdk.client.v2.train.run.start({ agent: props.agentID, kind: "continue", adapter: from.adapter, epochs })
      if (begun.error !== undefined || begun.data === undefined) throw new Error(refusalOf(begun.error))
      if (begun.data.refused !== undefined) return refused(begun.data.refused)
      showToast({ variant: "success", icon: "circle-check", title: language.t("settings.train.more.started", { adapter: from.adapter, epochs }) })
    } catch (error) {
      failed(error)
    } finally {
      setBusy(false)
      refresh()
      props.onChanged?.()
    }
  }

  const pipelineEpochs = () => status()?.pipelines.find((item) => item.model === plan()?.model)?.values["EPOCHS"] ?? "2"

  const savePlan = (change: { sleepAt?: string | null; memoryBudget?: number | null; noThinkShare?: number | null; epochs?: number | null; eraseIdentity?: boolean; testAfter?: boolean; unlearn?: boolean; unlearnPhrases?: string[]; identity?: { reasoningStyle?: string; answerStyle?: string } }) =>
    void ctx()
      ?.sdk.client.v2.train.plan.set({ agentID: props.agentID, ...change })
      .then((response) => {
        if (response.error !== undefined || response.data === undefined) throw new Error(refusalOf(response.error))
        if (!response.data.ok) refused(response.data.error ?? "")
        return statusActions.refetch()
      })
      .catch(failed)

  const cancel = async (run: TrainRun) => {
    const yes = await confirm({
      title: language.t("settings.train.active.cancel.title", { name: agentName() }),
      description: language.t(run.kind === "write" ? "settings.train.active.cancel.write" : "settings.train.active.cancel.description", { name: agentName() }),
      confirmLabel: language.t("settings.train.active.cancel"),
      destructive: true,
    })
    if (!yes) return
    void ctx()
      ?.sdk.client.v2.train.run.cancel({ runID: run.id })
      .then((response) => {
        if (response.error !== undefined) throw new Error(refusalOf(response.error))
        refresh()
      })
      .catch(failed)
  }

  const undo = async (run: TrainRun) => {
    const yes = await confirm({
      title: language.t("settings.train.undo.title", { name: agentName(), adapter: run.adapter ?? "" }),
      description: language.t(run.previousAdapter === undefined ? "settings.train.undo.first" : "settings.train.undo.description", {
        name: agentName(),
        previous: run.previousAdapter ?? "",
      }),
      confirmLabel: language.t("settings.train.undo"),
      destructive: true,
    })
    if (!yes) return
    setBusy(true)
    try {
      const response = await ctx()?.sdk.client.v2.train.lora.lever({ agentID: props.agentID, lever: { kind: "undo" } })
      if (response === undefined) return
      if (response.error !== undefined || response.data === undefined) throw new Error(refusalOf(response.error))
      if (!response.data.ok) return refused(response.data.error ?? "")
      showToast({ variant: "success", icon: "circle-check", title: response.data.message ?? language.t("settings.lora.done") })
    } catch (error) {
      failed(error)
    } finally {
      setBusy(false)
      refresh()
      askBoxAgain()
      props.onChanged?.()
    }
  }

  const stopTraining = async () => {
    const yes = await confirm({
      title: language.t("officer.train.stop.title", { name: agentName() }),
      description: language.t("officer.train.stop.description"),
      confirmLabel: language.t("officer.train.stop.action"),
      destructive: true,
    })
    if (!yes) return
    void ctx()
      ?.sdk.client.v2.train.plan.remove({ agentID: props.agentID })
      .then((response) => {
        if (response.error !== undefined) throw new Error(refusalOf(response.error))
        refresh()
      })
      .catch(failed)
  }

  const chooseDataset = async () => {
    const server = sdk()?.server
    if (server === undefined) return
    pickDirectory({
      server,
      title: language.t("settings.train.dataset"),
      mode: "file",
      multiple: false,
      onSelect: (picked) => {
        if (typeof picked !== "string") return
        void ctx()
          ?.sdk.client.v2.train.dataset.choose({ agentID: props.agentID, file: picked })
          .then((response) => {
            if (response.error !== undefined || response.data === undefined) throw new Error(refusalOf(response.error))
            if (!response.data.ok) return refused(response.data.error ?? "")
            showToast({
              variant: "success",
              icon: "circle-check",
              title: language.t("settings.train.persona.imported", {
                name: agentName(),
                conversations: response.data.examples ?? 0,
                memories: 0,
              }),
              description: response.data.file,
            })
            refresh()
          })
          .catch(failed)
      },
    })
  }

  const editDataset = () => {
    const current = ctx()
    if (current === undefined) return
    const train = current.sdk.client.v2.train
    const client: DatasetClient = {
      open: async () => {
        const response = await train.dataset.document({ agentID: props.agentID })
        if (response.error !== undefined || response.data === undefined) throw new Error(refusalOf(response.error))
        const opened = response.data
        if (!opened.ok || opened.document === undefined) throw new Error(opened.error ?? "")
        return {
          document: opened.document as DatasetDocument,
          agentName: opened.agentName ?? agentName(),
          userName: opened.userName ?? "",
          ...(opened.file === undefined ? {} : { file: opened.file }),
          ...(opened.convertedFrom === undefined ? {} : { convertedFrom: opened.convertedFrom }),
        }
      },
      save: async (document) => {
        const response = await train.dataset.save({ agentID: props.agentID, document })
        if (response.error !== undefined || response.data === undefined) throw new Error(refusalOf(response.error))
        return response.data
      },
    }
    dialog.push(() => <DialogDataset agentName={agentName()} client={client} onSaved={() => refresh()} />)
  }

  const saveExample = () =>
    void ctx()
      ?.sdk.client.v2.train.dataset.example({ agentID: props.agentID })
      .then((response) => {
        if (response.error !== undefined || response.data === undefined) throw new Error(refusalOf(response.error))
        if (!response.data.ok) return refused(response.data.error ?? "")
        showToast({ variant: "success", icon: "circle-check", title: response.data.file })
      })
      .catch(failed)

  const timeOf = (millis: number) => new Date(millis).toLocaleString()
  const logTail = () => {
    const log = detail()?.log ?? ""
    return log.length > LOG_TAIL_CHARS ? log.slice(-LOG_TAIL_CHARS) : log
  }

  return (
    <div class="flex flex-col gap-6" data-slot="officer-train" data-agent={props.agentID}>
      <div class="settings-v2-section">
        <h3 class="settings-v2-section-title">{language.t("officer.train.title")}</h3>
        <SettingsListV2>
          <SettingsRowV2
            title={language.t("officer.train.model")}
            description={
              <Show when={chosen()} fallback={language.t("officer.train.model.none")}>
                {(pipeline) => (
                  <span class="flex flex-col gap-0.5">
                    <span class="inline-flex items-center gap-1.5" data-slot="officer-train-health">
                      <span class={`shrink-0 size-1.5 rounded-full ${healthDot(pipeline())}`} />
                      {language.t(healthKey(pipeline()))}
                    </span>
                    <Show when={pipeline().health?.detail}>
                      {(said) => <span class="whitespace-pre-wrap select-text text-[12px] text-v2-text-text-faint">{said()}</span>}
                    </Show>
                  </span>
                )}
              </Show>
            }
            info={language.t("officer.train.model.more")}
          >
            <div class="flex min-w-0 flex-wrap items-center justify-end gap-2">
              <Show
                when={pipelines().length > 0}
                fallback={
                  <ButtonV2 data-action="officer-train-ask-nova" variant="neutral" size="small" onClick={() => void askNova(undefined).catch(failed)}>
                    {language.t("officer.train.nova.ask")}
                  </ButtonV2>
                }
              >
                <SelectV2<Pipeline>
                  appearance="inline"
                  aria-label={language.t("officer.train.model")}
                  options={pipelines()}
                  current={chosen()}
                  value={(item) => item.model}
                  label={(item) => item.model}
                  placement="bottom-end"
                  gutter={6}
                  onSelect={(item) => item && setPicked(item.model)}
                />
                <ButtonV2 data-action="officer-train-check" variant="neutral" size="small" disabled={busy()} onClick={check}>
                  {language.t("settings.pipeline.check")}
                </ButtonV2>
              </Show>
            </div>
          </SettingsRowV2>
          <Show when={ctx() !== undefined && chosen() !== undefined ? chosenModel() : undefined} keyed>
            {(model) => <RunsOnRow ctx={ctx()!} agent={props.agentID} agentName={agentName()} model={model} asked={boxAsked()} onChanged={refresh} />}
          </Show>
          <Show when={testable()}>
            <SettingsRowV2
              title={language.t("settings.train.test.title")}
              description={
                <span class="flex flex-col gap-0.5">
                  <span>{language.t("settings.train.test.detail")}</span>
                  <Show when={lastScore("base")}>
                    {(base) => (
                      <span data-slot="officer-train-test-scores" class="flex flex-col gap-0.5 select-text">
                        <Show
                          when={lastScore(plan()?.adapter)}
                          fallback={<span class="text-v2-text-text-muted">{language.t("settings.train.test.noLora")}</span>}
                        >
                          {(lora) => (
                            <span
                              data-slot="officer-train-test-lora"
                              class={(lora().score ?? 0) < (base().score ?? 0) ? "text-v2-state-fg-danger" : "text-v2-text-text-base"}
                            >
                              {language.t("settings.train.test.lora", { adapter: plan()?.adapter ?? "", score: scoreLabel(lora()) })}
                            </span>
                          )}
                        </Show>
                        <span data-slot="officer-train-test-base" class="text-v2-text-text-muted">
                          {language.t("settings.train.test.base", { score: scoreLabel(base()) })}
                        </span>
                      </span>
                    )}
                  </Show>
                </span>
              }
              info={language.t("settings.train.test.more")}
            >
              <ButtonV2 data-action="officer-train-test" variant="neutral" disabled={cannotStart()} onClick={() => void test()}>
                {language.t("settings.train.test.action")}
              </ButtonV2>
            </SettingsRowV2>
          </Show>
          <Show when={plan()}>
            <SettingsRowV2
              title={language.t("settings.train.plan.sleepAt")}
              description={language.t("officer.train.sleepAt.detail")}
              info={language.t("settings.train.plan.sleepAt.more")}
            >
              <div class="w-[120px]">
                <TextInputV2
                  type="time"
                  appearance="base"
                  value={plan()?.sleepAt ?? ""}
                  data-action="officer-train-sleep-at"
                  aria-label={language.t("settings.train.plan.sleepAt")}
                  onChange={(event) => savePlan({ sleepAt: event.currentTarget.value === "" ? null : event.currentTarget.value })}
                />
              </div>
            </SettingsRowV2>
          </Show>
        </SettingsListV2>
      </div>

      <Show when={active()}>
        {(run) => {
          const percent = () => Math.round((run().progress ?? 0) * 100)
          return (
            <div class="settings-v2-section" data-slot="officer-train-active" data-failed={run().message === undefined ? undefined : "true"}>
              <h3 class="settings-v2-section-title">{language.t("settings.train.active.title")}</h3>
              <SettingsListV2>
                <SettingsRowV2
                  title={`${language.t(RUN_KIND_KEY[run().kind])} · ${run().step ?? "-"}`}
                  description={
                    <div class="flex flex-col gap-1.5">
                      <div class="h-1.5 overflow-hidden rounded-full bg-v2-background-bg-layer-02">
                        <div
                          class={`h-full rounded-full transition-[width] ${run().message === undefined ? "bg-v2-icon-icon-accent" : "bg-v2-state-fg-danger"}`}
                          style={{ width: `${percent()}%` }}
                        />
                      </div>
                      <Show when={run().message}>
                        {(message) => (
                          <span data-slot="officer-train-active-failure" class="select-text text-[13px] text-v2-state-fg-danger">
                            {language.t("settings.train.active.failed", { message: message() })}
                          </span>
                        )}
                      </Show>
                      <Show when={run().cancelRequested}>
                        <span data-slot="officer-train-active-restoring" class="text-[13px] text-v2-text-text-base">
                          {language.t("settings.train.active.restoring")}
                        </span>
                      </Show>
                      <span class="text-[12px] text-v2-text-text-muted">
                        {language.t("settings.train.active.progress", { percent: percent() })}
                        {" · "}
                        <span data-slot="officer-train-active-elapsed">{language.t("settings.train.active.elapsed", { time: elapsedSince(run().started) })}</span>
                        <Show when={run().epochs}>{(epochs) => <> · {language.t("settings.train.epochs.count", { epochs: epochs() })}</>}</Show>
                        <Show when={lossText(run().loss)}>{(loss) => <span data-slot="officer-train-active-loss"> · {language.t("settings.train.loss.current", { loss: loss() })}</span>}</Show>
                        <Show when={lossText(run().validationLoss)}>{(loss) => <> · {language.t("settings.train.loss.validation", { loss: loss() })}</>}</Show>
                        {" · "}
                        {language.t("settings.train.active.started", { time: timeOf(run().started) })}
                      </span>
                      <details data-slot="officer-train-active-log" open={logOpen()} onToggle={(event) => setLogOpen(event.currentTarget.open)}>
                        <summary class="cursor-pointer text-[13px] text-v2-text-text-muted">{language.t("settings.train.active.log")}</summary>
                        <pre class="mt-2 max-h-[320px] overflow-auto whitespace-pre-wrap break-all rounded bg-v2-background-bg-deep p-2 text-[12px] text-v2-text-text-muted select-text">
                          {logTail() || language.t("settings.train.active.logEmpty")}
                        </pre>
                      </details>
                    </div>
                  }
                  info={language.t("settings.train.active.progress.more")}
                >
                  <ButtonV2
                    data-action="officer-train-cancel"
                    variant="neutral"
                    disabled={run().cancelRequested}
                    onClick={() => void cancel(run())}
                  >
                    {run().cancelRequested ? language.t("settings.train.active.stopping") : language.t("settings.train.active.cancel")}
                  </ButtonV2>
                </SettingsRowV2>
              </SettingsListV2>
            </div>
          )
        }}
      </Show>

      <Show when={active() === undefined}>
        <div class="settings-v2-section" data-slot="officer-train-dataset">
          <h3 class="settings-v2-section-title">{language.t("officer.train.more")}</h3>
          <SettingsListV2>
            <Show when={plan()}>
              {(current) => (
                <>
                  <SettingsRowV2
                    title={language.t("settings.train.dataset")}
                    description={
                      <span class="flex flex-col gap-0.5">
                        <span>{language.t("settings.train.dataset.detail")}</span>
                        <Show when={current().datasetFile}>
                          {(file) => <span data-slot="officer-train-dataset-file" class="select-text break-all text-v2-text-text-base">{file()}</span>}
                        </Show>
                        <Show when={current().datasetCheck}>{(check) => <DatasetCheckView check={check()} />}</Show>
                        <Show when={current().persona}>
                          {(source) => (
                            <span data-slot="officer-train-persona-source" class="text-v2-text-text-base">
                              {language.t("settings.train.persona.source", { file: source().file, time: timeOf(source().at) })}
                            </span>
                          )}
                        </Show>
                      </span>
                    }
                    info={<p>{language.t("settings.train.dataset.more")}</p>}
                  >
                    <div class="flex flex-wrap items-center justify-end gap-2">
                      <ButtonV2 data-action="officer-train-dataset-edit" variant="neutral" size="small" onClick={editDataset}>
                        {language.t("settings.train.dataset.edit")}
                      </ButtonV2>
                      <ButtonV2
                        data-action="officer-train-dataset-choose"
                        variant="neutral"
                        size="small"
                        disabled={active() !== undefined}
                        onClick={() => void chooseDataset()}
                      >
                        {language.t("settings.train.dataset.use")}
                      </ButtonV2>
                      <ButtonV2
                        data-action="officer-train-dataset-example"
                        variant="neutral"
                        size="small"
                        disabled={active() !== undefined}
                        onClick={() => void saveExample()}
                      >
                        {language.t("settings.train.dataset.example")}
                      </ButtonV2>
                    </div>
                  </SettingsRowV2>
                  <SettingsRowV2
                    title={language.t("settings.train.epochs")}
                    description={language.t("settings.train.epochs.detail")}
                    info={<p>{language.t("settings.train.epochs.more")}</p>}
                  >
                    <SettingsNumberFieldV2
                      class="w-[140px]"
                      value={() => current().epochs}
                      onCommit={(next) => savePlan({ epochs: next })}
                      onClear={() => savePlan({ epochs: null })}
                      min={1}
                      max={50}
                      placeholder={pipelineEpochs()}
                      ariaLabel={language.t("settings.train.epochs")}
                    />
                  </SettingsRowV2>
                  <Show when={testable()}>
                    <SettingsRowV2
                      title={language.t("settings.train.testAfter")}
                      description={language.t("settings.train.testAfter.detail")}
                    >
                      <Switch
                        data-action="officer-train-test-after"
                        checked={current().testAfter === true}
                        onChange={(checked) => savePlan({ testAfter: checked })}
                        aria-label={language.t("settings.train.testAfter")}
                      />
                    </SettingsRowV2>
                  </Show>
                  <RequiresLevel min="advanced">
                    <SettingsRowV2
                      title={language.t("settings.train.unlearn")}
                      description={language.t("settings.train.unlearn.detail")}
                      info={<p>{language.t("settings.train.unlearn.more")}</p>}
                    >
                      <div class="flex w-full max-w-[420px] flex-col items-end gap-2">
                        <Switch
                          data-action="officer-train-unlearn"
                          checked={current().unlearn === true}
                          onChange={(checked) => savePlan({ unlearn: checked })}
                          aria-label={language.t("settings.train.unlearn")}
                        />
                        <Show when={current().unlearn === true}>
                          <textarea
                            data-action="officer-train-unlearn-phrases"
                            rows="3"
                            class="w-full rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1 text-[12px] text-v2-text-text-base"
                            placeholder={language.t("settings.train.unlearn.placeholder")}
                            aria-label={language.t("settings.train.unlearn.phrases")}
                            value={(current().unlearnPhrases ?? []).join("\n")}
                            onChange={(event) =>
                              savePlan({ unlearnPhrases: event.currentTarget.value.split("\n").map((line) => line.trim()).filter((line) => line !== "") })
                            }
                          />
                        </Show>
                      </div>
                    </SettingsRowV2>
                  </RequiresLevel>
                </>
              )}
            </Show>
              <SettingsRowV2
                title={language.t("officer.train.now")}
                description={
                  busyElsewhere()
                    ? language.t("officer.train.now.busy")
                    : plan()?.adapter === undefined
                      ? language.t("officer.train.now.first", { name: agentName() })
                      : language.t("officer.train.now.next", { name: agentName(), adapter: plan()?.adapter ?? "" })
                }
                info={language.t("settings.train.plan.trainNow.more")}
              >
                <ButtonV2 data-action="officer-train-now" variant="gold" disabled={cannotStart()} aria-busy={launching()} onClick={() => void train()}>
                  {language.t(launching() ? "officer.train.now.starting" : "officer.train.now.action")}
                </ButtonV2>
              </SettingsRowV2>
            <Show when={plan()}>
              {(current) => (
                <>
                  <RequiresLevel min="advanced">
                    <SettingsRowV2
                      title={language.t("settings.train.eraseIdentity")}
                      description={language.t("settings.train.eraseIdentity.detail")}
                      info={<p>{language.t("settings.train.eraseIdentity.more")}</p>}
                    >
                      <Switch
                        data-action="officer-train-erase-identity"
                        checked={current().eraseIdentity === true}
                        onChange={(checked) => savePlan({ eraseIdentity: checked })}
                        aria-label={language.t("settings.train.eraseIdentity")}
                      />
                    </SettingsRowV2>
                  </RequiresLevel>
                  <RequiresLevel min="advanced">
                    <SettingsRowV2
                      title={language.t("settings.train.plan.memory")}
                      description={language.t("settings.train.plan.memory.detail")}
                      info={
                        <>
                          <p>{language.t("settings.train.plan.memory.more")}</p>
                          <p>{language.t("settings.train.plan.style.more")}</p>
                        </>
                      }
                    >
                      <div class="flex w-full max-w-[420px] flex-col gap-2">
                        <SettingsNumberFieldV2
                          class="w-[140px]"
                          value={() => current().memoryBudget}
                          onCommit={(next) => savePlan({ memoryBudget: next })}
                          onClear={() => savePlan({ memoryBudget: null })}
                          min={50}
                          max={100000}
                          placeholder="2000"
                          ariaLabel={language.t("settings.train.plan.memory.budget")}
                        />
                        <TextInputV2
                          appearance="base"
                          maxLength={1000}
                          placeholder={language.t("settings.train.plan.style.reasoning.placeholder")}
                          value={current().identity?.reasoningStyle ?? ""}
                          aria-label={language.t("settings.train.plan.style.reasoning")}
                          onChange={(event) => savePlan({ identity: { reasoningStyle: event.currentTarget.value.trim() } })}
                        />
                        <TextInputV2
                          appearance="base"
                          maxLength={1000}
                          placeholder={language.t("settings.train.plan.style.answer.placeholder")}
                          value={current().identity?.answerStyle ?? ""}
                          aria-label={language.t("settings.train.plan.style.answer")}
                          onChange={(event) => savePlan({ identity: { answerStyle: event.currentTarget.value.trim() } })}
                        />
                      </div>
                    </SettingsRowV2>
                    <SettingsRowV2
                      title={language.t("settings.train.plan.noThink")}
                      description={language.t("settings.train.plan.noThink.detail")}
                      info={<p>{language.t("settings.train.plan.noThink.more")}</p>}
                    >
                      <SettingsNumberFieldV2
                        class="w-[140px]"
                        value={() => current().noThinkShare}
                        onCommit={(next) => savePlan({ noThinkShare: next })}
                        onClear={() => savePlan({ noThinkShare: null })}
                        min={0}
                        max={50}
                        placeholder="20"
                        ariaLabel={language.t("settings.train.plan.noThink")}
                      />
                    </SettingsRowV2>
                    <SettingsRowV2 title={language.t("officer.train.stop")} description={language.t("officer.train.stop.detail")}>
                      <ButtonV2 data-action="officer-train-stop" variant="neutral" size="small" disabled={active() !== undefined} onClick={() => void stopTraining()}>
                        {language.t("officer.train.stop.action")}
                      </ButtonV2>
                    </SettingsRowV2>
                  </RequiresLevel>
                </>
              )}
            </Show>
          </SettingsListV2>
        </div>
      </Show>

      <div class="settings-v2-section" data-slot="officer-train-last-run">
        <h3 class="settings-v2-section-title">{language.t("settings.train.last.title")}</h3>
        <Show
          when={history()[0]}
          fallback={<p class="settings-v2-field-description">{language.t("settings.train.last.empty")}</p>}
        >
          {(entry) => (
            <SettingsListV2>
                <SettingsRowV2
                  title={
                    <span class="inline-flex items-center gap-2">
                      <span class={`shrink-0 size-1.5 rounded-full ${RUN_STATE_DOT[entry().state]}`} />
                      {language.t(RUN_STATE_KEY[entry().state])} · {language.t(RUN_KIND_KEY[entry().kind])}
                    </span>
                  }
                  description={
                    <span class="flex flex-col gap-0.5">
                      <span>
                        {[
                          language.t(RUN_KIND_KEY[entry().kind]),
                          ...(runDetailParts(entry()).adapter === undefined ? [] : [language.t("settings.train.recent.adapter", { adapter: runDetailParts(entry()).adapter! })]),
                          ...(runDetailParts(entry()).examples === undefined
                            ? []
                            : [language.t("settings.train.recent.examples", { examples: runDetailParts(entry()).examples! })]),
                          ...(entry().epochs === undefined ? [] : [language.t("settings.train.epochs.count", { epochs: entry().epochs! })]),
                          ...(entry().continues === undefined ? [] : [language.t("settings.train.recent.continues", { adapter: entry().continues! })]),
                        ].join(" · ")}
                      </span>
                      <Show when={lossText(entry().loss) !== undefined || lossText(entry().validationLoss) !== undefined}>
                        <span data-slot="officer-train-run-loss">
                          {[
                            ...(lossText(entry().loss) === undefined ? [] : [language.t("settings.train.loss.final", { loss: lossText(entry().loss)! })]),
                            ...(lossText(entry().validationLoss) === undefined ? [] : [language.t("settings.train.loss.validation", { loss: lossText(entry().validationLoss)! })]),
                          ].join(" · ")}
                        </span>
                      </Show>
                      <Show when={entry().message}>
                        <span class={`select-text ${entry().state === "failed" ? "text-v2-state-fg-danger" : ""}`}>{entry().message}</span>
                      </Show>
                    </span>
                  }
                >
                  <div class="flex flex-wrap items-center justify-end gap-2">
                    <span class="text-[12px] text-v2-text-text-muted">{timeOf(entry().finished ?? entry().started)}</span>
                    <Show when={canContinue(entry())}>
                      <TrainMore disabled={busy() || active() !== undefined} onTrain={(epochs) => void continueRun(entry(), epochs)} />
                    </Show>
                    <Show when={entry().state === "succeeded" && entry().adapter !== undefined && entry().adapter === plan()?.adapter && (entry().kind === "priming" || entry().kind === "nightly" || entry().kind === "import")}>
                      <ButtonV2
                        data-action="officer-train-undo"
                        variant="neutral"
                        size="small"
                        disabled={busy() || active() !== undefined}
                        onClick={() => void undo(entry())}
                      >
                        {language.t("settings.train.undo")}
                      </ButtonV2>
                    </Show>
                  </div>
                </SettingsRowV2>
            </SettingsListV2>
          )}
        </Show>
      </div>

      <Show when={plan() !== undefined ? ctx() : undefined} keyed>
        {(current) => (
          <div class="settings-v2-section" data-slot="officer-train-lora">
            <h3 class="settings-v2-section-title">{language.t("officer.train.lora")}</h3>
            <LoraLevers ctx={current} agent={props.agentID} agentName={agentName()} model={plan()?.model} onPulled={refresh}>
              <SettingsRowV2
                title={language.t("officer.train.clear")}
                description={language.t("officer.train.clear.detail", { model: plan()?.model ?? "" })}
              >
                <ButtonV2 data-action="officer-train-clear" variant="neutral" size="small" disabled={busy() || inFlight()} onClick={() => void clearLoras()}>
                  {language.t("officer.train.clear.action")}
                </ButtonV2>
              </SettingsRowV2>
            </LoraLevers>
          </div>
        )}
      </Show>

    </div>
  )
}

const CHECK_TONE: Record<"info" | "weak" | "strong", string> = {
  info: "text-v2-text-text-muted",
  weak: "text-v2-state-fg-warning",
  strong: "text-v2-state-fg-danger",
}

type DatasetCheck = NonNullable<V2TrainGetResponse["plans"][number]["datasetCheck"]>

const DatasetCheckView: Component<{ readonly check: DatasetCheck }> = (props) => {
  const language = useLanguage()
  return (
    <span data-slot="officer-train-dataset-check" class="flex flex-col gap-0.5">
      <Show
        when={"conversations" in props.check ? props.check : undefined}
        fallback={<span class={CHECK_TONE.strong}>{"error" in props.check ? props.check.error : ""}</span>}
      >
        {(check) => (
          <>
            <span class="text-v2-text-text-base">
              {language.t("settings.train.check.summary", {
                conversations: check().conversations,
                thinking: check().thinking,
                tools: check().toolCalls,
                code: check().code,
                math: check().math,
                epochs: check().epochs,
                passes: check().passes,
              })}
            </span>
            <Index each={check().warnings}>
              {(warning) => (
                <span data-level={warning().level} class={CHECK_TONE[warning().level]}>
                  {warning().text}
                </span>
              )}
            </Index>
          </>
        )}
      </Show>
    </span>
  )
}

const TrainMore: Component<{ readonly disabled: boolean; readonly onTrain: (epochs: number) => void }> = (props) => {
  const language = useLanguage()
  const [epochs, setEpochs] = createSignal(2)
  return (
    <span class="inline-flex items-center gap-1.5" data-slot="officer-train-more">
      <span class="w-[64px]">
        <TextInputV2
          type="number"
          appearance="base"
          min={1}
          max={50}
          value={String(epochs())}
          aria-label={language.t("settings.train.more.epochs")}
          onChange={(event) => {
            const next = Math.round(Number(event.currentTarget.value))
            setEpochs(Number.isFinite(next) ? Math.min(50, Math.max(1, next)) : 2)
          }}
        />
      </span>
      <ButtonV2 data-action="officer-train-more" variant="neutral" size="small" disabled={props.disabled} onClick={() => props.onTrain(epochs())}>
        {language.t("settings.train.more.action")}
      </ButtonV2>
    </span>
  )
}
