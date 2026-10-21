import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js"
import { Icon } from "@novaclaw/ui/v2/icon"
import { useGlobal } from "@/context/global"
import { useServer, ServerConnection } from "@/context/server"
import { useServerSync } from "@/context/server-sync"
import { useLanguage } from "@/context/language"
import { schedulerSnapshot, type SchedulerModel } from "@/utils/scheduler-api"
import {
  groupSchedulerByModel,
  INHERITED_MODEL,
  INHERITED_MODEL_LABEL,
  placementForDeviceKey,
  type SchedulerSessionRef,
} from "@/utils/scheduler-grouping"
import { type DeviceConfigEntry, type DevicePolicyChange } from "@/utils/scheduler-device-policy"
import { SchedulerModelGroupCard } from "./debug-scheduler"
import { listDebugSessions } from "./debug-process"
import { retrySessionExecution, sessionExecutions, stopSessionExecution } from "@/utils/session-execution-api"
import { shouldSuppressSessionExecutionError } from "@/utils/session-execution-error"
import { formatServerError } from "@/utils/server-errors"
import { showToast } from "@/utils/toast"
import { createSettledResource } from "@/utils/settled-resource"
import { sessionHref } from "@/utils/session-route"
import { instanceGlobalDirectory } from "@/utils/routing-directory"


export function SchedulerPanel() {
  const language = useLanguage()
  const global = useGlobal()
  const server = useServer()
  const serverSync = useServerSync()

  const focused = createMemo(() => server.current ?? global.servers.list()[0])

  const [schedTick, setSchedTick] = createSignal(0)
  const schedDirectory = () => {
    const conn = focused()
    if (!conn) return undefined
    const path = global.ensureServerCtx(conn).sync.data.path
    return instanceGlobalDirectory(path)
  }

  const [scheduler] = createSettledResource(
    () => {
      const conn = focused()
      const dir = schedDirectory()
      return conn && dir !== undefined ? { conn, dir, t: schedTick() } : undefined
    },
    ({ conn, dir }) => schedulerSnapshot(conn.http, { directory: dir }),
  )

  const [processRoster] = createSettledResource(
    () => {
      const conn = focused()
      return conn ? { conn } : undefined
    },
    ({ conn }) => listDebugSessions(global.ensureServerCtx(conn).sdk.client),
  )

  const modelDisplayName = (ref: { readonly providerID: string; readonly id: string }) =>
    serverSync().data.config.models?.[ref.id]?.name ?? ref.id

  const schedulerPlacement = (deviceKey: string) =>
    placementForDeviceKey(deviceKey, (ref) => serverSync().data.config.models?.[ref.id])

  const schedulerSessionIndex = createMemo(() => {
    const index = new Map<string, SchedulerSessionRef>()
    const conn = focused()
    if (!conn) return index
    const key = ServerConnection.key(conn)
    for (const row of processRoster() ?? []) {
      const ref = row.model
      const archived = row.time.archived !== undefined
      index.set(row.id, {
        modelKey: ref === undefined ? INHERITED_MODEL : `${ref.providerID}/${ref.id}`,
        label: ref === undefined ? INHERITED_MODEL_LABEL : modelDisplayName(ref),
        title: row.title,
        agent: row.agent,
        ...(archived ? {} : { href: sessionHref(key, row.id) }),
      })
    }
    return index
  })
  const schedulerDevices = createMemo(() => scheduler()?.devices ?? [])
  const schedulerModelView = createMemo(() => scheduler()?.models ?? [])
  const schedulerAssignedModels = createMemo(() =>
    schedulerModelView()
      .filter((model: SchedulerModel) => model.assigned)
      .map((model) => ({ modelKey: model.key, label: model.label, officers: model.officers, state: model.state })),
  )
  const recoveryFor = (modelKey: string) => schedulerModelView().find((model) => model.key === modelKey)?.recovery
  const schedulerModelGroups = createMemo(() =>
    groupSchedulerByModel(
      schedulerDevices(),
      (id) => schedulerSessionIndex().get(id),
      schedulerPlacement,
      schedulerAssignedModels(),
    ),
  )
  const schedulerBackends = createMemo(() => {
    const backends = new Map<string, string>()
    for (const group of schedulerModelGroups()) {
      for (const deviceKey of group.deviceKeys) {
        const owner = backends.get(deviceKey)
        if (owner === undefined || group.key < owner) backends.set(deviceKey, group.key)
      }
    }
    return backends
  })
  const [expandedSchedulerGroups, setExpandedSchedulerGroups] = createSignal<ReadonlySet<string>>(new Set())
  const schedulerGroupFolded = (key: string) => !expandedSchedulerGroups().has(key)
  const setSchedulerGroupFolded = (key: string, folded: boolean) => {
    setExpandedSchedulerGroups((previous) => {
      if (previous.has(key) === !folded) return previous
      const next = new Set(previous)
      if (folded) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const [expandedSchedulerPolicies, setExpandedSchedulerPolicies] = createSignal<ReadonlySet<string>>(new Set())
  const setSchedulerPolicyFolded = (key: string, folded: boolean) => {
    setExpandedSchedulerPolicies((previous) => {
      if (previous.has(key) === !folded) return previous
      const next = new Set(previous)
      if (folded) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const schedulerPolicy = (group: {
    readonly key: string
    readonly label: string
    readonly deviceKeys: readonly string[]
  }) => {
    if (group.deviceKeys.length !== 1) return undefined
    const deviceKey = group.deviceKeys[0]!
    const owner = schedulerBackends().get(deviceKey)
    const device = schedulerDevices().find((candidate) => candidate.deviceKey === deviceKey)
    if (owner !== group.key || device === undefined) return undefined
    return {
      device,
      entry: deviceConfigs()[deviceKey],
      devices: deviceConfigs(),
      saving: savingDevice() === deviceKey,
      onApply: (change: DevicePolicyChange) => void applyDevicePolicy(change, deviceKey, group.label),
      folded: !expandedSchedulerPolicies().has(group.key),
      onFoldChange: (folded: boolean) => setSchedulerPolicyFolded(group.key, folded),
    }
  }

  const [schedulerAuto, setSchedulerAuto] = createSignal(true)
  const [schedulerReadAt, setSchedulerReadAt] = createSignal<number | undefined>(undefined)
  const [schedulerClock, setSchedulerClock] = createSignal(Date.now())
  createEffect(
    on(scheduler, (value) => {
      if (value !== undefined) setSchedulerReadAt(Date.now())
    }),
  )
  onMount(() => {
    const refresh = setInterval(() => {
      if (!schedulerAuto()) return
      setSchedTick((value) => value + 1)
    }, 5_000)
    const clock = setInterval(() => setSchedulerClock(Date.now()), 1_000)
    onCleanup(() => {
      clearInterval(refresh)
      clearInterval(clock)
    })
  })

  const deviceConfigs = () =>
    (serverSync().data.config as { devices?: Record<string, DeviceConfigEntry> }).devices ?? {}
  const [savingDevice, setSavingDevice] = createSignal<string | undefined>(undefined)
  const applyDevicePolicy = async (change: DevicePolicyChange, deviceKey: string, label: string) => {
    setSavingDevice(deviceKey)
    try {
      await serverSync().updateConfig({ devices: { [change.deviceID]: change.entry } } as never)
      if (change.clear.length > 0) {
        await serverSync().removeConfig(change.clear.map((field) => ["devices", change.deviceID, field]))
      }
      setSchedTick((value) => value + 1)
      showToast({
        title: change.created ? `Scheduling set for ${label}` : `Scheduling updated for ${label}`,
      })
    } catch (error) {
      showToast({
        variant: "error",
        title: "Could not update the schedule",
        description: formatServerError(error, language.t),
      })
    } finally {
      setSavingDevice(undefined)
    }
  }

  const [executionTick, setExecutionTick] = createSignal(0)
  const [executions] = createSettledResource(
    () => {
      const conn = focused()
      return conn ? { conn, t: executionTick() } : undefined
    },
    ({ conn }) => sessionExecutions(conn.http),
  )
  const executionBySession = createMemo(() =>
    Object.fromEntries((executions() ?? []).map((attempt) => [attempt.sessionID, attempt])),
  )
  const actOnExecution = async (action: "retry" | "stop", sessionID: string) => {
    const conn = focused()
    if (!conn) return
    const directory = schedDirectory() ?? ""
    try {
      if (action === "retry") await retrySessionExecution(conn.http, sessionID, directory)
      else await stopSessionExecution(conn.http, sessionID, directory)
      setExecutionTick((v) => v + 1)
      showToast({ title: action === "retry" ? "Session retry started" : "Session stopped" })
    } catch (error) {
      if (shouldSuppressSessionExecutionError(error, sessionID)) return
      showToast({
        title: action === "retry" ? "Could not retry session" : "Could not stop session",
        description: formatServerError(error, language.t),
        variant: "error",
      })
    }
  }

  const section = "debug-panel"
  const heading = "debug-panel-heading"
  const title = "debug-panel-title"
  const hint = "debug-panel-hint"
  const btn = "debug-action disabled:pointer-events-none disabled:opacity-40"

  return (
    <div class={section} data-panel="scheduler">
      <div class={heading}>
        <span class={title}>{language.t("debug.page.scheduler")}</span>
        <span class={hint}>
          live admission control, grouped by MODEL — each backend's cap, its FIFO queue, and the slice each holder is on
        </span>
        <div class="ml-auto flex flex-wrap items-center gap-2">
          <button
            type="button"
            class={btn}
            aria-pressed={schedulerAuto()}
            title="Read the snapshot again every few seconds, so a policy change shows up in the queues it moves."
            onClick={() => setSchedulerAuto((value) => !value)}
          >
            <Icon name={schedulerAuto() ? "stop" : "play"} size="small" class="mr-1 inline-block align-[-2px]" />
            {schedulerAuto() ? "Tracking live" : "Paused"}
          </button>
          <button type="button" class={btn} onClick={() => setSchedTick((t) => t + 1)}>
            {language.t("debug.page.refresh")}
          </button>
        </div>
        <details class="debug-sched-help">
          <summary>Help</summary>
          <dl class="debug-sched-help-grid">
            <dt>Ns</dt>
            <dd>
              seconds a named turn may still keep this model before the queue's head takes it — the per-model Time
              slice, shrinking live
            </dd>
            <dt>t/s</dt>
            <dd>combined streaming throughput of the turns running on this model, live</dd>
            <dt>retrying</dt>
            <dd>
              the model is not answering; the harness probes it again on a doubling delay, 2 s up to 30 minutes.
              The count is consecutive failures on record — how far into that cadence the endpoint is
            </dd>
            <dt>interactive</dt>
            <dd>a turn a person is watching; it owns the next free slot</dd>
            <dt>batch</dt>
            <dd>a sub-agent, goal-oriented or scheduled turn</dd>
            <dt>maint</dt>
            <dd>
              a background pass (summary, title, label) — it runs on, and holds a seat of, the model and officer it
              belongs to
            </dd>
            <dt>waiting</dt>
            <dd>queued for a slot; contention, not a fault</dd>
            <dt>#N in line</dt>
            <dd>
              its place in the device's FIFO queue; the device goes to #1, and nothing can be taken out of the line
              except by the holder's own slice lapsing
            </dd>
            <dt>slice</dt>
            <dd>the seconds left of the Time slice that holder is running off; 0 means it yields at its next boundary</dd>
          </dl>
        </details>
      </div>
      <div class="px-4 pb-3">
        <Show
          when={scheduler()}
          fallback={
            <div class={hint}>
              {scheduler.loading
                ? "loading…"
                : scheduler.failed
                  ? "could not be read — this is NOT the same as an idle scheduler"
                  : "no instance connected"}
            </div>
          }
        >
          <div class="debug-sched">
            <Show
              when={schedulerModelGroups().length > 0}
              fallback={<div class={hint}>nothing in flight, queued, or recently finished</div>}
            >
              <div class="debug-sched-groups">
                <For each={schedulerModelGroups()}>
                  {(group) => (
                    <SchedulerModelGroupCard
                      group={group}
                      readAt={schedulerReadAt()}
                      now={() => schedulerClock()}
                      rate={(sessionID) => serverSync().session.data.session_live(sessionID)?.tps}
                      compaction={(ownerID) => {
                        const status = serverSync().session.data.session_status[ownerID]
                        if (status?.type !== "busy" || status.timing === undefined) return undefined
                        const phase = status.timing.phases.findLast(
                          (candidate) => candidate.phase === "compaction" && candidate.completedAt === undefined,
                        )
                        return phase === undefined ? undefined : { startedAt: phase.startedAt }
                      }}
                      policy={schedulerPolicy(group)}
                      recovery={recoveryFor(group.key)}
                      folded={schedulerGroupFolded(group.key)}
                      onFoldChange={(folded) => setSchedulerGroupFolded(group.key, folded)}
                      executionState={(sessionID) => executionBySession()[sessionID]?.state}
                      onAction={(action, sessionID) => void actOnExecution(action, sessionID)}
                    />
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  )
}
