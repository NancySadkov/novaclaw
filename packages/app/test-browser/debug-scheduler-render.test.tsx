import { afterEach, describe, expect, test } from "bun:test"
import { createSignal, For } from "solid-js"
import { render } from "solid-js/web"
import { MemoryRouter, Route } from "@solidjs/router"
import { SchedulerDeviceCard, SchedulerModelGroupCard } from "@/pages/debug-scheduler"
import type { SchedulerDevice } from "@/utils/scheduler-api"
import type { DeviceConfigEntry, DevicePolicyChange } from "@/utils/scheduler-device-policy"
import type { SchedulerModelEntry, SchedulerModelGroup } from "@/utils/scheduler-grouping"
import { openMaintenance, type SchedulerMaintenance } from "@/utils/scheduler-maintenance"


let dispose: (() => void) | undefined
let host: HTMLDivElement | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ""
})

const device = (over: Partial<SchedulerDevice> & Pick<SchedulerDevice, "deviceKey">): SchedulerDevice => ({
  deviceKey: over.deviceKey,
  concurrency: over.concurrency ?? 4,
  minRunMs: over.minRunMs ?? 0,
  inFlightInteractive: over.inFlightInteractive ?? [],
  inFlightBatch: over.inFlightBatch ?? [],
  waiting: over.waiting ?? [],
  inFlightHoldMs: over.inFlightHoldMs,
  queue: over.queue,
})

function mount(props: {
  device: SchedulerDevice
  label?: string
  entry?: DeviceConfigEntry
  devices?: Record<string, DeviceConfigEntry>
  saving?: boolean
}): { changes: DevicePolicyChange[] } {
  host = document.createElement("div")
  document.body.appendChild(host)
  const changes: DevicePolicyChange[] = []
  dispose = render(
    () => (
      <SchedulerDeviceCard
        device={props.device}
        label={props.label ?? props.device.deviceKey}
        entry={props.entry}
        devices={props.devices ?? {}}
        saving={props.saving ?? false}
        onApply={(change) => changes.push(change)}
      />
    ),
    host,
  )
  return { changes }
}

const input = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
const applyButton = () =>
  [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Apply")!

describe("SchedulerDeviceCard", () => {
  test("seeds the inputs from the stored policy and shows the live cap", () => {
    const entry: DeviceConfigEntry = {
      endpoints: ["http://host:8010"],
      concurrency: 3,
      minRunMs: 12_000,
      locality: "lan",
    }
    mount({
      device: device({ deviceKey: "spark", concurrency: 3 }),
      entry,
      devices: { spark: entry },
    })
    expect(input("Concurrency cap for spark").value).toBe("3")
    expect(input("Time slice in seconds for spark").value).toBe("12")
    expect(document.body.textContent).toContain("3 slots")
  })

  test("editing the cap applies a patch to the declared device and preserves its endpoints", () => {
    const { changes } = mount({
      device: device({ deviceKey: "spark" }),
      entry: { endpoints: ["http://host:8010"], concurrency: 4 },
      devices: { spark: { endpoints: ["http://host:8010"], concurrency: 4 } },
    })
    const field = input("Concurrency cap for spark")
    field.value = "2"
    field.dispatchEvent(new Event("input", { bubbles: true }))
    applyButton().click()
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ deviceID: "spark", created: false })
    expect(changes[0]!.entry).toEqual({ endpoints: ["http://host:8010"], concurrency: 2 })
  })

  test("an undeclared endpoint origin is named on apply, so the scheduler can key on it", () => {
    const { changes } = mount({ device: device({ deviceKey: "http://192.168.178.40:8010" }) })
    const field = input("Concurrency cap for http://192.168.178.40:8010")
    field.value = "1"
    field.dispatchEvent(new Event("input", { bubbles: true }))
    applyButton().click()
    expect(changes[0]).toMatchObject({ deviceID: "http://192.168.178.40:8010", created: true })
    expect(changes[0]!.entry).toEqual({ endpoints: [], concurrency: 1 })
  })

  test("blanking the time slice writes 0 — the live-effective spelling — rather than deleting it", () => {
    const { changes } = mount({
      device: device({ deviceKey: "spark", minRunMs: 5_000 }),
      entry: { endpoints: ["http://host:8010"], minRunMs: 5_000 },
      devices: { spark: { endpoints: ["http://host:8010"], minRunMs: 5_000 } },
    })
    const field = input("Time slice in seconds for spark")
    expect(field.value).toBe("5")
    field.value = ""
    field.dispatchEvent(new Event("input", { bubbles: true }))
    applyButton().click()
    expect(changes[0]!.entry).toEqual({ endpoints: ["http://host:8010"], minRunMs: 0 })
    expect(changes[0]!.clear).not.toContain("minRunMs")
  })

  test("a per-model device key gets a real editor, and the change is keyed by that key", () => {
    const { changes } = mount({
      device: device({ deviceKey: "provider.example/deepseek-v4-flash-vision-exp" }),
      entry: { endpoints: [] },
      devices: { "provider.example/deepseek-v4-flash-vision-exp": { endpoints: [] } },
    })
    expect(input("Concurrency cap for provider.example/deepseek-v4-flash-vision-exp")).not.toBeNull()
    expect(document.body.textContent).not.toContain("no shared backend")
    const field = input("Time slice in seconds for provider.example/deepseek-v4-flash-vision-exp")
    field.value = "3600"
    field.dispatchEvent(new Event("input", { bubbles: true }))
    applyButton().click()
    expect(changes[0]!.deviceID).toBe("provider.example/deepseek-v4-flash-vision-exp")
    expect(changes[0]!.entry).toEqual({ endpoints: [], minRunMs: 3_600_000 })
  })

  test("a locality choice is carried into the change", () => {
    const { changes } = mount({
      device: device({ deviceKey: "spark" }),
      entry: { endpoints: ["http://host:8010"] },
      devices: { spark: { endpoints: ["http://host:8010"] } },
    })
    ;[...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Remote")!.click()
    applyButton().click()
    expect(changes[0]!.entry).toEqual({ endpoints: ["http://host:8010"], locality: "remote" })
  })
})

const modelEntry = (
  over: Partial<SchedulerModelEntry> & Pick<SchedulerModelEntry, "id" | "state">,
): SchedulerModelEntry => ({
  id: over.id,
  state: over.state,
  deviceKey: over.deviceKey ?? "spark",
  deviceLabel: over.deviceLabel ?? "spark",
  ...(over.queuePosition === undefined ? {} : { queuePosition: over.queuePosition }),
  session: over.session ?? { modelKey: "spark/holo3.1", label: "Holo 3.1", title: over.id, href: `/s/${over.id}` },
  ...(over.substitution === undefined ? {} : { substitution: over.substitution }),
  ...(over.holdMs === undefined ? {} : { holdMs: over.holdMs }),
})

const group: SchedulerModelGroup = {
  key: "spark/holo3.1",
  label: "Holo 3.1",
  deviceKeys: ["spark"],
  waiting: ["ses_b"],
  inFlight: 1,
  substituted: 0,
  counts: { interactive: 1, batch: 0, midTurn: 0, waiting: 1 },
  officers: ["alchemist"],
  state: "generating",
  entries: [
    modelEntry({ id: "ses_a", state: "interactive", holdMs: 12_000 }),
    modelEntry({
      id: "ses_b",
      state: "waiting",
      queuePosition: 1,
      session: { modelKey: "spark/holo3.1", label: "Holo 3.1", title: "A queued turn", href: "/s/ses_b" },
    }),
  ],
}

function mountGroup(
  executionState: (sessionID: string) => string | undefined,
  options?: {
    policy?: Parameters<typeof SchedulerModelGroupCard>[0]["policy"]
    readAt?: number
    now?: () => number
    rate?: (sessionID: string) => number | undefined
    maintenance?: (ownerID: string) => SchedulerMaintenance | undefined
    folded?: boolean
    onFoldChange?: (folded: boolean) => void
    recovery?: { readonly failures: number; readonly next: number }
    group?: SchedulerModelGroup
  },
) {
  host = document.createElement("div")
  document.body.appendChild(host)
  const actions: Array<{ action: string; sessionID: string }> = []
  dispose = render(
    () => (
      <MemoryRouter>
        <Route
          path="/"
          component={() => (
            <SchedulerModelGroupCard
              group={options?.group ?? group}
              readAt={options?.readAt}
              now={options?.now}
              rate={options?.rate}
              maintenance={options?.maintenance}
              policy={options?.policy}
              recovery={options?.recovery}
              folded={options?.folded}
              onFoldChange={options?.onFoldChange}
              executionState={executionState}
              onAction={(action, sessionID) => actions.push({ action, sessionID })}
            />
          )}
        />
      </MemoryRouter>
    ),
    host,
  )
  return { actions }
}

describe("SchedulerModelGroupCard", () => {
  test("names the model, names the flying turn and its hold, and prints the queue", () => {
    mountGroup(() => undefined)
    const card = document.querySelector('[data-slot="debug-scheduler-model"]')!
    expect(card.getAttribute("data-model")).toBe("spark/holo3.1")
    expect(card.textContent).toContain("Holo 3.1")
    const flying = card.querySelector<HTMLElement>(".debug-sched-flying")!
    expect(flying).not.toBeNull()
    expect(flying.textContent).toContain("ses_a")
    expect(flying.textContent).toContain("12s")
    expect(card.textContent).not.toContain("in flight")
    expect(card.textContent).toContain("1 waiting")
    expect(card.textContent).toContain("slice 12s")
    expect(card.textContent).toContain("#1 in line")
    expect(card.textContent).toContain("A queued turn")
  })

  test("an officer compacting on its own seat shows how long it has been compacting", () => {
    const readAt = 1_000_000
    mountGroup(() => undefined, {
      readAt,
      now: () => readAt + 65_000,
      group: {
        ...group,
        entries: [
          modelEntry({ id: "ses_owner", state: "batch" }),
        ],
      },
      maintenance: (ownerID) =>
        ownerID === "ses_owner" ? openMaintenance([{ phase: "compaction", startedAt: readAt - 10_000 }]) : undefined,
    })
    const card = document.querySelector('[data-slot="debug-scheduler-model"]')!
    expect(card.textContent).toContain("compacting 1:15")
  })

  test("an officer reviewing its exit on its own seat says so, with how long it has taken", () => {
    const readAt = 1_000_000
    mountGroup(() => undefined, {
      readAt,
      now: () => readAt + 5_000,
      group: { ...group, entries: [modelEntry({ id: "ses_owner", state: "batch" })] },
      maintenance: (ownerID) =>
        ownerID === "ses_owner" ? openMaintenance([{ phase: "exit-review", startedAt: readAt - 2_000 }]) : undefined,
    })
    const chip = document.querySelector('[data-maintenance="exit-review"]')!
    expect(chip.textContent).toContain("reviewing exit 0:07")
  })

  const idleGroup: SchedulerModelGroup = {
    key: "local/beta",
    label: "Beta",
    deviceKeys: [],
    waiting: [],
    inFlight: 0,
    substituted: 0,
    counts: { interactive: 0, batch: 0, midTurn: 0, waiting: 0 },
    entries: [],
    officers: ["alchemist"],
    state: "idle",
  }

  test("an assigned model with nothing on it is DRAWN, and NAMES its officer", () => {
    mountGroup(() => undefined, { group: idleGroup })
    const card = document.querySelector('[data-slot="debug-scheduler-model"]')!
    expect(card.getAttribute("data-model")).toBe("local/beta")
    expect(card.textContent).toContain("Beta")
    expect(card.textContent).toContain("alchemist")
    expect(card.textContent).not.toContain("idle")
    expect(card.textContent).not.toContain("retrying")
  })

  test("an officer WAITING on a model reads as connecting, not as the model failing", () => {
    mountGroup(() => undefined, { group: { ...idleGroup, state: "connecting" } })
    const card = document.querySelector('[data-slot="debug-scheduler-model"]')!
    expect(card.textContent).toContain("connecting · alchemist")
    expect(card.querySelector('[data-tone="connecting"]')).not.toBeNull()
    expect(card.textContent).not.toContain("retrying")
  })

  test("a model being retried is marked with its attempt count and next probe", () => {
    const now = 1_000_000
    mountGroup(() => undefined, {
      group: idleGroup,
      now: () => now,
      recovery: { failures: 4, next: now + 8_000 },
    })
    const card = document.querySelector('[data-slot="debug-scheduler-model"]')!
    expect(card.textContent).toContain("retrying · 4 attempts")
    expect(card.textContent).toContain("alchemist")
    const chip = card.querySelector('[data-tone="retry"]')
    expect(chip).not.toBeNull()
    expect(chip!.getAttribute("title")).toContain("next probe in 8s")
  })

  test("the head prints the model's combined live t/s — and NOTHING at all when nothing streams", () => {
    mountGroup(() => undefined, {
      group: { ...group, entries: [modelEntry({ id: "ses_a", state: "interactive" })] },
      rate: (id) => (id === "ses_a" ? 42.4 : undefined),
    })
    const rate = document.querySelector<HTMLElement>(".debug-sched-rate")!
    expect(rate.textContent).toContain("42")
    expect(rate.textContent).toContain("t/s")

    document.body.innerHTML = ""
    mountGroup(() => undefined, { group: { ...group, entries: [modelEntry({ id: "ses_a", state: "interactive" })] } })
    expect(document.querySelector<HTMLElement>(".debug-sched-rate")).toBeNull()
  })

  test("a substituted turn is shown under the model serving it and names its assignment", () => {
    mountGroup(() => undefined, {
      group: {
        ...group,
        substituted: 1,
        waiting: ["ses_stand_in"],
        counts: { interactive: 0, batch: 0, midTurn: 0, waiting: 1 },
        entries: [
          modelEntry({
            id: "ses_stand_in",
            state: "waiting",
            queuePosition: 1,
            session: { modelKey: "zen/longcat-2.5", label: "Longcat 2.5", title: "Geryon", href: "/s/ses_stand_in" },
            substitution: { assignedKey: "zen/longcat-2.5", assignedLabel: "Longcat 2.5" },
          }),
        ],
      },
    })
    const card = document.querySelector('[data-slot="debug-scheduler-model"]')!
    expect(card.textContent).toContain("1 substituted")
    const assignment = card.querySelector<HTMLElement>(".debug-sched-entry [data-tone='substitute']")!
    expect(assignment).not.toBeNull()
    expect(assignment.textContent).toContain("from Longcat 2.5")
    expect(assignment.getAttribute("title")).toContain("zen/longcat-2.5")
  })

  test("🔴 a row names the model it sits on, never the gateway serving it", () => {
    mountGroup(() => undefined, {
      group: {
        ...group,
        entries: [
          modelEntry({
            id: "ses_on_spark",
            state: "batch",
            deviceKey: "192-168-178-40-8010-v1/qwen3.8-flash-next",
            deviceLabel: "qwen3.8-flash-next",
            session: {
              modelKey: "spark-holo/holo3.1",
              label: "Holo 3.1",
              title: "On another backend",
              href: "/s/ses_on_spark",
            },
          }),
        ],
      },
    })
    const card = document.querySelector('[data-slot="debug-scheduler-model"]')!
    expect(card.textContent).toContain("qwen3.8-flash-next")
    expect(card.textContent).not.toContain("192-168-178-40-8010-v1")
  })

  test("the head never draws a slot count — the flying turns make capacity obvious", () => {
    mountGroup(() => undefined)
    const card = document.querySelector('[data-slot="debug-scheduler-model"]')!
    expect(card.textContent).not.toContain("slot")
  })

  test("two flying turns are both named; a third folds the head back to a count", () => {
    const two: SchedulerModelGroup = {
      ...group,
      inFlight: 2,
      waiting: [],
      entries: [
        modelEntry({ id: "ses_a", state: "interactive", holdMs: 9_000 }),
        modelEntry({
          id: "ses_b",
          state: "batch",
          holdMs: 4_000,
          session: { modelKey: "spark/holo3.1", label: "Holo 3.1", title: "Geryon" },
        }),
      ],
    }
    mountGroup(() => undefined, { group: two })
    const named = [...document.querySelectorAll<HTMLElement>(".debug-sched-flying")]
    expect(named.map((chip) => chip.textContent)).toEqual(["ses_a9s", "Geryon4s"])
    expect(document.body.textContent).not.toContain("in flight")

    document.body.innerHTML = ""
    mountGroup(() => undefined, {
      group: {
        ...group,
        inFlight: 3,
        waiting: [],
        entries: [
          modelEntry({ id: "ses_a", state: "interactive" }),
          modelEntry({ id: "ses_b", state: "batch" }),
          modelEntry({ id: "ses_c", state: "batch" }),
        ],
      },
    })
    expect(document.body.textContent).toContain("3 in flight")
    expect(document.querySelector(".debug-sched-flying")).toBeNull()
  })

  test("the countdown shrinks with our clock between reads, and a disabled window draws no seconds", () => {
    mountGroup(() => undefined, {
      group: { ...group, entries: [modelEntry({ id: "ses_a", state: "interactive", holdMs: 9_000 })] },
      readAt: 1_000,
      now: () => 4_000,
    })
    const chip = document.querySelector<HTMLElement>(".debug-sched-flying")!
    expect(chip.textContent).toContain("6s")

    document.body.innerHTML = ""
    mountGroup(() => undefined, { group: { ...group, entries: [modelEntry({ id: "ses_a", state: "interactive" })] } })
    const noHold = document.querySelector<HTMLElement>(".debug-sched-flying")!
    expect(noHold.textContent).toBe("ses_a")
  })

  test("a model group is folded until the caller expands it, and its head is the summary", () => {
    mountGroup(() => undefined)
    const fold = document.querySelector<HTMLDetailsElement>("details.debug-sched-group-fold")
    expect(fold).not.toBeNull()
    expect(fold!.open).toBe(false)
    expect(fold!.querySelector("summary.debug-sched-group-head")).not.toBeNull()
  })

  test("an expanded fold survives the snapshot rebuilding the group object", () => {
    host = document.createElement("div")
    document.body.appendChild(host)
    const [groups, setGroups] = createSignal<readonly SchedulerModelGroup[]>([group])
    const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set())
    dispose = render(
      () => (
        <MemoryRouter>
          <Route
            path="/"
            component={() => (
              <For each={groups()}>
                {(item) => (
                  <SchedulerModelGroupCard
                    group={item}
                    folded={!expanded().has(item.key)}
                    onFoldChange={(folded) =>
                      setExpanded((previous) => {
                        const next = new Set(previous)
                        if (folded) next.delete(item.key)
                        else next.add(item.key)
                        return next
                      })
                    }
                    executionState={() => undefined}
                    onAction={() => undefined}
                  />
                )}
              </For>
            )}
          />
        </MemoryRouter>
      ),
      host,
    )
    const fold = document.querySelector<HTMLDetailsElement>("details.debug-sched-group-fold")!
    expect(fold.open).toBe(false)
    fold.open = true
    setGroups([{ ...group }])
    expect(document.querySelector<HTMLDetailsElement>("details.debug-sched-group-fold")!.open).toBe(true)
  })

  test("the scheduling controls live under the model, never as a provider name", () => {
    mountGroup(() => undefined, {
      policy: {
        device: device({ deviceKey: "http://192.168.178.40:8010", concurrency: 2 }),
        entry: { endpoints: ["http://192.168.178.40:8010"], concurrency: 2 },
        devices: { "http://192.168.178.40:8010": { endpoints: ["http://192.168.178.40:8010"], concurrency: 2 } },
        saving: false,
        onApply: () => undefined,
      },
    })
    const card = document.querySelector('[data-slot="debug-scheduler-model"]')!
    expect(document.querySelector("details.debug-sched-policy > summary")?.textContent).toBe("Scheduling")
    expect(document.querySelector('input[aria-label="Concurrency cap for Holo 3.1"]')).not.toBeNull()
    expect(card.textContent).not.toContain("192.168.178.40")
  })

  test("the nested Scheduling editor folds under caller control", () => {
    const folds: boolean[] = []
    mountGroup(() => undefined, {
      policy: {
        device: device({ deviceKey: "spark", concurrency: 2 }),
        entry: { endpoints: ["http://host:8010"], concurrency: 2 },
        devices: { spark: { endpoints: ["http://host:8010"], concurrency: 2 } },
        saving: false,
        onApply: () => undefined,
        folded: false,
        onFoldChange: (folded) => folds.push(folded),
      },
    })
    const policy = document.querySelector<HTMLDetailsElement>("details.debug-sched-policy")!
    expect(policy.open).toBe(true)
    policy.open = false
    expect(folds).toEqual([true])
  })

  test("a running session offers Stop, a paused one Retry, and each calls back", () => {
    const { actions } = mountGroup((id) => (id === "ses_a" ? "busy" : "paused"))
    const buttons = [...document.querySelectorAll("button")]
    const stop = buttons.find((button) => button.textContent?.trim() === "Stop")!
    const retry = buttons.find((button) => button.textContent?.trim() === "Retry")!
    expect(stop).toBeDefined()
    expect(retry).toBeDefined()
    stop.click()
    retry.click()
    expect(actions).toEqual([
      { action: "stop", sessionID: "ses_a" },
      { action: "retry", sessionID: "ses_b" },
    ])
  })
})
