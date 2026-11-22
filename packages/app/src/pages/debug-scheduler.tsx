import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js"
import { A } from "@solidjs/router"
import type { SchedulerDevice } from "@/utils/scheduler-api"
import {
  UNRESOLVED_MODEL,
  type SchedulerEntryState,
  type SchedulerModelEntry,
  type SchedulerModelGroup,
} from "@/utils/scheduler-grouping"
import {
  devicePolicyChange,
  devicePolicyDraft,
  parseDevicePolicy,
  type DeviceConfigEntry,
  type DeviceLocality,
  type DevicePolicyChange,
} from "@/utils/scheduler-device-policy"
import type { SchedulerMaintenance } from "@/utils/scheduler-maintenance"
import { showToast } from "@/utils/toast"
import { formatTokensPerSecond } from "@/utils/token-rate"


const formatElapsed = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1000))
  const seconds = total % 60
  const minutes = Math.floor(total / 60) % 60
  const hours = Math.floor(total / 3600)
  const pad = (value: number) => String(value).padStart(2, "0")
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`
}

const SCHEDULER_STATE_LABEL: Record<SchedulerEntryState, string> = {
  interactive: "interactive",
  batch: "batch",
  midTurn: "tool",
  waiting: "waiting",
}

const LOCALITY_OPTIONS: readonly { readonly value: "" | DeviceLocality; readonly label: string }[] = [
  { value: "", label: "Auto" },
  { value: "local", label: "Local" },
  { value: "lan", label: "LAN" },
  { value: "remote", label: "Remote" },
]

export const SchedulerDeviceCard = (props: {
  device: SchedulerDevice
  label: string
  entry: DeviceConfigEntry | undefined
  devices: Readonly<Record<string, DeviceConfigEntry>>
  saving: boolean
  onApply: (change: DevicePolicyChange) => void
}) => {
  const seed = devicePolicyDraft(props.entry, props.device.minRunMs)
  const [concurrency, setConcurrency] = createSignal(seed.concurrency)
  const [minRunSeconds, setMinRunSeconds] = createSignal(seed.minRunSeconds)
  const [prefillTimeoutSeconds, setPrefillTimeoutSeconds] = createSignal(seed.prefillTimeoutSeconds)
  const [locality, setLocality] = createSignal<"" | DeviceLocality>(seed.locality)
  createEffect(
    on(
      () => JSON.stringify(props.entry ?? null),
      () => {
        const next = devicePolicyDraft(props.entry, props.device.minRunMs)
        setConcurrency(next.concurrency)
        setMinRunSeconds(next.minRunSeconds)
        setPrefillTimeoutSeconds(next.prefillTimeoutSeconds)
        setLocality(next.locality)
      },
      { defer: true },
    ),
  )

  const active = () => props.device.inFlightInteractive.length + props.device.inFlightBatch.length
  const queued = () => props.device.waiting.length

  const apply = () => {
    const parsed = parseDevicePolicy({
      concurrency: concurrency(),
      minRunSeconds: minRunSeconds(),
      prefillTimeoutSeconds: prefillTimeoutSeconds(),
      locality: locality(),
    })
    if (!parsed.ok) {
      showToast({ variant: "error", title: parsed.message })
      return
    }
    const change = devicePolicyChange({
      deviceKey: props.device.deviceKey,
      devices: props.devices,
      values: parsed,
    })
    props.onApply(change)
  }

  return (
    <div class="debug-sched-device" data-slot="debug-scheduler-device" data-device={props.device.deviceKey}>
      <div class="flex min-w-0 flex-wrap items-center gap-1.5">
        <span class="debug-sched-device-name">{props.label}</span>
        <Show when={props.device.locality}>
          {(value) => (
            <span class="debug-sched-chip" data-tone={value()}>
              {value()}
            </span>
          )}
        </Show>
        <span class="debug-sched-chip">
          {props.device.concurrency ?? "—"} slot{props.device.concurrency === 1 ? "" : "s"}
        </span>
        <span class="debug-sched-chip">{active()} active</span>
        <Show when={queued() > 0}>
          <span class="debug-sched-chip" data-tone="lan">
            {queued()} queued
          </span>
        </Show>
        <Show when={props.device.minRunMs > 0}>
          <span class="debug-sched-chip">slice {Math.round(props.device.minRunMs / 1000)}s</span>
        </Show>
      </div>
      <label class="debug-sched-field">
        <span title="Maximum concurrent generations across foreground and background work.">
          Concurrency cap
        </span>
        <input
          class="debug-sched-input"
          inputmode="numeric"
          value={concurrency()}
          placeholder="inherit"
          aria-label={`Concurrency cap for ${props.label}`}
          onInput={(event) => setConcurrency(event.currentTarget.value)}
        />
      </label>
      <label class="debug-sched-field">
        <span title="Seconds one turn keeps this backend before the queue's head takes it — the same Time slice the model's Scheduler settings sets; 0 disables it.">
          Time slice (s)
        </span>
        <input
          class="debug-sched-input"
          inputmode="numeric"
          value={minRunSeconds()}
          placeholder="inherit"
          aria-label={`Time slice in seconds for ${props.label}`}
          onInput={(event) => setMinRunSeconds(event.currentTarget.value)}
        />
      </label>
      <label class="debug-sched-field">
        <span title="Seconds one attempt may wait for this backend's first reply token before the connection counts as lost. Blank inherits the instance-wide prefill timeout.">
          Prefill timeout (s)
        </span>
        <input
          class="debug-sched-input"
          inputmode="numeric"
          value={prefillTimeoutSeconds()}
          placeholder="inherit"
          aria-label={`Prefill timeout in seconds for ${props.label}`}
          onInput={(event) => setPrefillTimeoutSeconds(event.currentTarget.value)}
        />
      </label>
      <div class="debug-sched-field">
        <span>Locality</span>
        <div class="debug-sched-seg" role="group" aria-label={`Locality for ${props.label}`}>
          <For each={LOCALITY_OPTIONS}>
            {(option) => (
              <button
                type="button"
                data-on={locality() === option.value}
                aria-pressed={locality() === option.value}
                onClick={() => setLocality(option.value)}
              >
                {option.label}
              </button>
            )}
          </For>
        </div>
      </div>
      <div class="flex justify-end">
        <button
          type="button"
          class="debug-action disabled:pointer-events-none disabled:opacity-40"
          disabled={props.saving}
          onClick={apply}
        >
          {props.saving ? "Applying…" : "Apply"}
        </button>
      </div>
    </div>
  )
}

export const SchedulerModelGroupCard = (props: {
  group: SchedulerModelGroup
  readAt?: number
  now?: () => number
  rate?: (sessionID: string) => number | undefined
  maintenance?: (ownerID: string) => SchedulerMaintenance | undefined
  policy?: {
    readonly device: SchedulerDevice
    readonly entry: DeviceConfigEntry | undefined
    readonly devices: Readonly<Record<string, DeviceConfigEntry>>
    readonly saving: boolean
    readonly onApply: (change: DevicePolicyChange) => void
    readonly folded?: boolean
    readonly onFoldChange?: (folded: boolean) => void
  }
  recovery?: { readonly failures: number; readonly next: number; readonly reason?: string }
  folded?: boolean
  onFoldChange?: (folded: boolean) => void
  executionState: (sessionID: string) => string | undefined
  onAction: (action: "retry" | "stop", sessionID: string) => void
}) => {
  const actionFor = (sessionID: string): "retry" | "stop" | undefined => {
    const state = props.executionState(sessionID)
    if (state === undefined) return undefined
    if (["paused", "failed", "interrupted"].includes(state)) return "retry"
    if (["starting", "busy", "recovering"].includes(state)) return "stop"
    return undefined
  }
  const flying = createMemo(() =>
    props.group.entries.filter(
      (entry) =>
        entry.state === "interactive" || entry.state === "batch" || entry.state === "midTurn",
    ),
  )
  const tps = createMemo(() => props.group.entries.reduce((sum, entry) => sum + (props.rate?.(entry.id) ?? 0), 0))
  const flyerName = (entry: SchedulerModelEntry): string => entry.session?.title || entry.session?.agent || entry.id
  const flyerDetail = (entry: SchedulerModelEntry): string =>
    [entry.session?.agent, entry.id]
      .filter((part): part is string => part !== undefined && part !== "")
      .join(" · ")
  const maintenanceFor = (entry: SchedulerModelEntry): SchedulerMaintenance | undefined =>
    props.maintenance?.(entry.id)
  const holdSeconds = (entry: SchedulerModelEntry): number | undefined => {
    if (entry.holdMs === undefined) return undefined
    const elapsed = props.readAt === undefined ? 0 : Math.max(0, (props.now?.() ?? Date.now()) - props.readAt)
    return Math.max(0, Math.ceil((entry.holdMs - elapsed) / 1000))
  }
  const NAMED_FLYERS = 2
  const retrySeconds = (next: number): number => Math.max(0, Math.ceil((next - (props.now?.() ?? Date.now())) / 1000))
  return (
    <article class="debug-sched-group" data-slot="debug-scheduler-model" data-model={props.group.key}>
      {/* One details per MODEL GROUP. A model can hold a stream of turns and passes at once, so a
          group folds to a single line; the fold lives on the caller because this row is rebuilt on
          every snapshot read. */}
      <details
        class="debug-sched-group-fold"
        open={!(props.folded ?? true)}
        onToggle={(event) => {
          const open = event.currentTarget.open
          if (open !== !(props.folded ?? true)) props.onFoldChange?.(!open)
        }}
      >
        <summary class="debug-sched-group-head">
          <span
            class="debug-sched-group-name"
            title={props.group.key !== UNRESOLVED_MODEL ? props.group.key : undefined}
          >
            {props.group.label}
          </span>
          <span class="debug-sched-group-meta">
            {/* The model's own throughput, live — the one number an operator watching a backend
                wants before the per-turn detail. 🔴 AND NOTHING AT ALL WHEN NOTHING STREAMS. Owner,
                2026-10-13: a `— t/s` dash on every idle model is a column of dashes that reads as
                measurement; the chip is drawn only while there is a rate to report. */}
            <Show when={formatTokensPerSecond(tps()) !== undefined}>
              <span
                class="debug-sched-chip debug-sched-rate"
                title="Live streaming throughput of the turns on this model."
              >
                {formatTokensPerSecond(tps())} t/s
              </span>
            </Show>
            {/* The flying turns are NAMED, each with the seconds it may still keep the model, so a
                folded group says who is on the backend and how long it stays. When more turns are in
                flight than the head can name, it folds back to a count. */}
            <Show
              when={flying().length <= NAMED_FLYERS}
              fallback={<span class="debug-sched-chip">{flying().length} in flight</span>}
            >
              <For each={flying()}>
                {(entry) => (
                  <span class="debug-sched-chip debug-sched-flying" title={flyerDetail(entry)}>
                    <span class="debug-sched-flying-name">{flyerName(entry)}</span>
                    <Show when={holdSeconds(entry) !== undefined}>
                      <span class="debug-sched-flying-hold">{holdSeconds(entry)}s</span>
                    </Show>
                  </span>
                )}
              </For>
            </Show>
            <Show when={props.group.waiting.length > 0}>
              <span class="debug-sched-chip" data-tone="lan">
                {props.group.waiting.length} waiting
              </span>
            </Show>
            {/* 🔴 THE COUNT THAT MAKES A SUBSTITUTE PILE-UP VISIBLE AT A GLANCE. Owner, 2026-10-07:
                four officers queued on one two-slot box, every one of them a stand-in for a model of
                its own that was not answering. Without this the group reads as four unrelated models
                each with one waiter, and the box that is actually contended is nowhere on screen. */}
            <Show when={props.group.substituted > 0}>
              <span
                class="debug-sched-chip"
                data-tone="substitute"
                title="These turns are running on a substitute: the model their session is assigned did not serve them."
              >
                {props.group.substituted} substituted
              </span>
            </Show>
            {/* 🔴 A MODEL THE INSTANCE CANNOT REACH IS NAMED HERE, with its attempt count. Owner,
                2026-10-13: a model being retried holds no seat, so it never appeared as a device —
                the retry episode and how far into it the harness is were both invisible. */}
            <Show when={props.recovery}>
              {(recovery) => (
                <span
                  class="debug-sched-chip"
                  data-tone="retry"
                  title={`This model is not answering${recovery().reason === undefined ? "" : ` — ${recovery().reason}`}. The harness is probing it again on a doubling delay; next probe in ${retrySeconds(recovery().next)}s.`}
                >
                  retrying · {recovery().failures} {recovery().failures === 1 ? "attempt" : "attempts"}
                </span>
              )}
            </Show>
            {/* 🔴 ONLY WHAT THE ROWS DO NOT ALREADY SAY. Owner, 2026-10-13: *"no need to write
                `generating · <agent name>`, since we already have `<agent name> <ttl>`"* — the flying
                turns beside this are already named with their hold, so a model that is simply
                generating needs no second copy of the same fact. The same for a model nothing is on:
                *"`idle · <agent name>` is not required"* — the officer's name alone says who holds it.
                `connecting` is kept because it is the one word the rows cannot convey (every row on a
                contended model looks ordinary), and `retrying` already has its own chip above. */}
            <Show when={props.group.state === "connecting"}>
              <span
                class="debug-sched-chip"
                data-tone="connecting"
                title={`Assigned to ${props.group.officers.join(", ")} — waiting for a seat on this model.`}
              >
                connecting · {props.group.officers.join(", ")}
              </span>
            </Show>
            <Show when={props.group.state !== "connecting" && props.group.entries.length === 0 && props.group.officers.length > 0}>
              <span
                class="debug-sched-chip"
                data-tone={props.group.state}
                title={`Assigned to ${props.group.officers.join(", ")}.`}
              >
                {props.group.officers.join(", ")}
              </span>
            </Show>
          </span>
        </summary>
        <For each={props.group.entries}>
          {(entry) => {
            const action = () => actionFor(entry.id)
            return (
              <div class="debug-sched-entry">
                <div class="debug-sched-entry-main">
                  <span class="debug-sched-state" data-state={entry.state}>
                    {SCHEDULER_STATE_LABEL[entry.state]}
                  </span>
                  <Show
                    when={entry.session?.href}
                    fallback={<span class="debug-sched-entry-title">{entry.session?.title || entry.id}</span>}
                  >
                    {(href) => (
                      <A href={href()} class="debug-sched-entry-title hover:underline">
                        {entry.session?.title || entry.id}
                      </A>
                    )}
                  </Show>
                  <Show when={entry.session?.agent}>
                    <span class="debug-sched-chip">{entry.session?.agent}</span>
                  </Show>
                  {/* 🔴 A COMPACTION IS A LONG GENERATION, NOT A STUCK SEAT. Owner, 2026-10-10: a
                      compaction that waited out a shared single-seat device read as "Working…" with
                      nothing moving. The owner session's own turn timing carries the pass's start, so
                      the row shows how long it has been compacting and the reader can tell progress
                      from a hang. */}
                  <Show when={maintenanceFor(entry)}>
                    {(maintenance) => (
                      <span
                        class="debug-sched-chip"
                        data-tone="maintenance"
                        data-maintenance={maintenance().phase}
                        title={maintenance().title}
                      >
                        {maintenance().label} {formatElapsed((props.now?.() ?? Date.now()) - maintenance().startedAt)}
                      </span>
                    )}
                  </Show>
                  {/* 🔴 A SUBSTITUTED TURN NAMES BOTH MODELS. The group it sits in is the model that
                    served it, so without this chip its own assignment — the thing an operator may
                    need to repair, and the reason it is on this box at all — would be invisible. */}
                  <Show when={entry.substitution}>
                    {(sub) => (
                      <span
                        class="debug-sched-chip"
                        data-tone="substitute"
                        title={`Assigned ${sub().assignedKey} — this turn is running on the model its device serves instead.`}
                      >
                        from {sub().assignedLabel}
                      </span>
                    )}
                  </Show>
                  {/* The backend this entry sits on, named the way the operator named it — never the
                    `providerID/modelID` pair, and never a guess (owner, 2026-10-07/09: gateways and
                    clone keys are not nouns a person uses). */}
                  <Show when={entry.deviceKey !== props.group.key}>
                    <span class="debug-sched-chip">{entry.deviceLabel}</span>
                  </Show>
                </div>
                <div class="debug-sched-entry-side">
                  {/* The two facts that decide who runs next. A holder shows the seconds it may still
                      keep the model; a queued turn shows its place in the FIFO line, which is what the
                      device will actually honour. */}
                  <Show when={holdSeconds(entry) !== undefined || entry.queuePosition !== undefined}>
                    <span class="debug-sched-entry-stats">
                      <Show when={holdSeconds(entry)}>
                        {(hold) => (
                          <span title="Seconds this turn may still keep the model before the queue's head takes it.">
                            slice {hold()}s
                          </span>
                        )}
                      </Show>
                      <Show when={entry.queuePosition}>
                        {(position) => (
                          <span title="This turn's place in the device's FIFO queue; the device goes to #1.">
                            #{position()} in line
                          </span>
                        )}
                      </Show>
                    </span>
                  </Show>
                  <Show when={action()}>
                    {(kind) => (
                      <button class="hover:underline" onClick={() => props.onAction(kind(), entry.id)}>
                        {kind() === "retry" ? "Retry" : "Stop"}
                      </button>
                    )}
                  </Show>
                </div>
              </div>
            )
          }}
        </For>
        <Show when={props.policy}>
          {(policy) => (
            <details
              class="debug-sched-policy"
              open={!(policy().folded ?? true)}
              onToggle={(event) => {
                const open = event.currentTarget.open
                if (open !== !(policy().folded ?? true)) policy().onFoldChange?.(!open)
              }}
            >
              <summary>Scheduling</summary>
              <SchedulerDeviceCard
                device={policy().device}
                label={props.group.label}
                entry={policy().entry}
                devices={policy().devices}
                saving={policy().saving}
                onApply={policy().onApply}
              />
            </details>
          )}
        </Show>
      </details>
    </article>
  )
}
