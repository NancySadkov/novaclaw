import { describe, expect, test } from "bun:test"
import {
  groupSchedulerByModel,
  INHERITED_MODEL,
  liveModelKeyBySession,
  modelLabelForDeviceKey,
  placementForDeviceKey,
  UNRESOLVED_MODEL,
  type SchedulerPlacement,
  type SchedulerSessionRef,
} from "./scheduler-grouping"
import type { SchedulerDevice } from "./scheduler-api"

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

const ref = (label: string, over: Partial<SchedulerSessionRef> = {}): SchedulerSessionRef => ({
  modelKey: label.toLowerCase().replace(/\s+/g, "-"),
  label,
  ...over,
})

describe("groupSchedulerByModel", () => {
  test("groups sessions of different models under separate keys with their human names", () => {
    const sessions: Record<string, SchedulerSessionRef> = {
      a: ref("Holo 3.1", { modelKey: "spark-holo/holo3.1" }),
      b: ref("Space Bunny", { modelKey: "other/space-bunny-free" }),
      c: ref("Holo 3.1", { modelKey: "spark-holo/holo3.1" }),
    }
    const groups = groupSchedulerByModel(
      [
        device({
          deviceKey: "spark-device",
          inFlightInteractive: ["b"],
          inFlightBatch: ["a"],
          waiting: ["c"],
        }),
      ],
      (id) => sessions[id],
    )
    const byKey = Object.fromEntries(groups.map((group) => [group.key, group]))
    expect(Object.keys(byKey).sort()).toEqual(["other/space-bunny-free", "spark-holo/holo3.1"])
    expect(byKey["spark-holo/holo3.1"]!.entries.map((entry) => entry.id)).toEqual(["a", "c"])
    expect(byKey["spark-holo/holo3.1"]!.label).toBe("Holo 3.1")
    expect(byKey["spark-holo/holo3.1"]!.waiting).toEqual(["c"])
    expect(byKey["spark-holo/holo3.1"]!.deviceKeys).toEqual(["spark-device"])
    expect(byKey["spark-holo/holo3.1"]!.counts).toMatchObject({ batch: 1, waiting: 1 })
    expect(byKey["other/space-bunny-free"]!.entries[0]).toMatchObject({ id: "b", state: "interactive" })
    expect(groups[0]!.key).toBe("spark-holo/holo3.1")
  })

  test("a session in flight AND queued appears once, in its live state", () => {
    const groups = groupSchedulerByModel(
      [device({ deviceKey: "d", inFlightBatch: ["a"], waiting: ["a"], queue: ["a"] })],
      () => ref("Model"),
    )
    expect(groups).toHaveLength(1)
    expect(groups[0]!.entries).toHaveLength(1)
    expect(groups[0]!.entries[0]).toMatchObject({ id: "a", state: "batch" })
    expect(groups[0]!.entries[0]!.queuePosition).toBeUndefined()
    expect(groups[0]!.counts.batch).toBe(1)
    expect(groups[0]!.counts.waiting).toBe(0)
  })

  test("an unresolvable session is shown, not dropped", () => {
    const groups = groupSchedulerByModel([device({ deviceKey: "d", waiting: ["ghost"] })], () => undefined)
    expect(groups[0]!.key).toBe(UNRESOLVED_MODEL)
    expect(groups[0]!.waiting).toEqual(["ghost"])
    expect(groups[0]!.label).toBe("Unknown session")
  })

  test("a queued turn shows its place in the device's FIFO line", () => {
    const groups = groupSchedulerByModel(
      [device({ deviceKey: "d", waiting: ["first", "second"], queue: ["first", "second"] })],
      (id) => ({ modelKey: "m/model", label: "Model", title: id }),
    )
    expect(groups).toHaveLength(1)
    expect(groups[0]!.entries.map((entry) => entry.queuePosition)).toEqual([1, 2])
  })

  test("an older server that omits concurrency still reads", () => {
    const legacy: SchedulerDevice = {
      deviceKey: "d",
      minRunMs: 0,
      inFlightInteractive: ["a"],
      inFlightBatch: [],
      waiting: [],
    }
    const groups = groupSchedulerByModel([legacy], () => ref("Model"))
    expect(groups[0]!.entries.map((entry) => entry.id)).toEqual(["a"])
    expect(groups[0]!.counts.waiting).toBe(0)
  })
})

describe("groupSchedulerByModel with a placement join", () => {
  const onSpark = (deviceKey: string): SchedulerPlacement | undefined =>
    deviceKey === "spark/qwen3" ? { modelKey: "spark/qwen3", label: "Qwen 3.8" } : undefined

  test("a substituted session is grouped on the model that served it, and names its assignment", () => {
    const sessions: Record<string, SchedulerSessionRef> = {
      geryon: ref("Longcat 2.5", { modelKey: "zen/longcat-2.5" }),
      lamprias: ref("Space Bunny", { modelKey: "other/space-bunny-free" }),
    }
    const groups = groupSchedulerByModel(
      [device({ deviceKey: "spark/qwen3", concurrency: 2, inFlightBatch: ["geryon", "lamprias"] })],
      (id) => sessions[id],
      onSpark,
    )
    expect(groups).toHaveLength(1)
    expect(groups[0]!.key).toBe("spark/qwen3")
    expect(groups[0]!.label).toBe("Qwen 3.8")
    expect(groups[0]!.substituted).toBe(2)
    expect(groups[0]!.entries[0]!.substitution).toEqual({
      assignedKey: "zen/longcat-2.5",
      assignedLabel: "Longcat 2.5",
    })
  })

  test("a session on the model it asked for is not a substitution", () => {
    const groups = groupSchedulerByModel(
      [device({ deviceKey: "spark/qwen3", inFlightBatch: ["a"] })],
      () => ref("Qwen 3.8", { modelKey: "spark/qwen3" }),
      onSpark,
    )
    expect(groups[0]!.key).toBe("spark/qwen3")
    expect(groups[0]!.substituted).toBe(0)
    expect(groups[0]!.entries[0]!.substitution).toBeUndefined()
  })

  test("an unnameable device and an unassigned session both claim nothing", () => {
    const groups = groupSchedulerByModel(
      [device({ deviceKey: "spark-box", inFlightBatch: ["inh", "own"] })],
      (id) =>
        id === "inh"
          ? ref("Inherited", { modelKey: INHERITED_MODEL })
          : ref("Holo 3.1", { modelKey: "spark-holo/holo3.1" }),
      () => undefined,
    )
    expect(groups.map((group) => group.key).sort()).toEqual(["inherited", "spark-holo/holo3.1"])
    expect(groups.every((group) => group.substituted === 0)).toBe(true)
  })

  test("a session the roster cannot name still lands on the model that served it", () => {
    const groups = groupSchedulerByModel(
      [device({ deviceKey: "spark/qwen3", waiting: ["ghost"] })],
      () => undefined,
      onSpark,
    )
    expect(groups[0]!.key).toBe("spark/qwen3")
    expect(groups[0]!.label).toBe("Qwen 3.8")
    expect(groups[0]!.waiting).toEqual(["ghost"])
    expect(groups[0]!.substituted).toBe(0)
  })
})

describe("cloned models sharing one backend", () => {
  const PROVIDER = "192-168-178-40-8010-v1"
  const clones = [
    `${PROVIDER}/qwen3.8-flash-next`,
    `${PROVIDER}/qwen3.8-flash-next-copy`,
    `${PROVIDER}/qwen3.8-flash-next-copy-2`,
  ]
  const placement = (deviceKey: string): SchedulerPlacement | undefined =>
    clones.includes(deviceKey)
      ? { modelKey: deviceKey, label: deviceKey.slice(deviceKey.lastIndexOf("/") + 1) }
      : undefined
  const roster: Record<string, SchedulerSessionRef> = {
    ses_daedalus: { modelKey: clones[0]!, label: "qwen3.8-flash-next" },
    ses_geryon: { modelKey: clones[1]!, label: "qwen3.8-flash-next (copy)" },
    ses_lamprias: { modelKey: clones[2]!, label: "qwen3.8-flash-next (copy 2)" },
  }
  const resolve = (id: string) => roster[id]

  test("running officers show once each, on their own clone, with no duplication", () => {
    const groups = groupSchedulerByModel(
      [
        device({ deviceKey: clones[0]!, inFlightBatch: ["ses_daedalus"] }),
        device({ deviceKey: clones[1]!, inFlightBatch: ["ses_geryon"] }),
        device({ deviceKey: clones[2]!, inFlightBatch: ["ses_lamprias"] }),
      ],
      resolve,
      placement,
    )
    expect(groups).toHaveLength(3)
    for (const key of clones) {
      const group = groups.find((candidate) => candidate.key === key)!
      expect(group).toBeDefined()
      expect(group.entries).toHaveLength(1)
      expect(group.entries[0]).toMatchObject({ state: "batch" })
    }
    expect(groups.every((group) => group.substituted === 0)).toBe(true)
    expect(groups.reduce((total, group) => total + group.inFlight, 0)).toBe(3)
  })

  test("a session holding on one clone and queued on another renders once, as the holder", () => {
    const groups = groupSchedulerByModel(
      [
        device({ deviceKey: clones[0]!, waiting: ["ses_geryon"], queue: ["ses_geryon"] }),
        device({ deviceKey: clones[1]!, inFlightBatch: ["ses_geryon"] }),
      ],
      resolve,
      placement,
    )
    const entries = groups.flatMap((group) => group.entries)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ id: "ses_geryon", state: "batch" })
    expect(groups).toHaveLength(1)
    expect(groups[0]!.key).toBe(clones[1])
  })

  test("every entry badges its backend by display name", () => {
    const groups = groupSchedulerByModel(
      [
        device({
          deviceKey: "provider/qwen3.8-flash-next-copy-3",
          inFlightBatch: ["ses_hire"],
          waiting: ["ses_geryon"],
        }),
      ],
      (id) =>
        id === "ses_geryon"
          ? {
              modelKey: "provider/qwen3.8-flash-next-copy-3",
              label: "flash-next-vip",
              title: "Geryon",
              agent: "Geryon",
            }
          : undefined,
      (deviceKey) =>
        deviceKey === "provider/qwen3.8-flash-next-copy-3"
          ? { modelKey: deviceKey, label: "flash-next-vip" }
          : undefined,
    )
    const vip = groups.find((group) => group.key === "provider/qwen3.8-flash-next-copy-3")!
    expect(vip.entries.map((entry) => entry.id)).toEqual(["ses_hire", "ses_geryon"])
    expect(vip.entries[0]).toMatchObject({ deviceLabel: "flash-next-vip" })
    expect(vip.entries[1]).toMatchObject({ id: "ses_geryon", deviceLabel: "flash-next-vip" })
    expect(vip.entries[1]!.session).toMatchObject({ title: "Geryon", agent: "Geryon" })
    const shown = groups.flatMap((group) => [
      group.label,
      ...group.entries.flatMap((entry) => [entry.deviceLabel, entry.session?.label ?? ""]),
    ])
    expect(shown.join(" ")).not.toContain("qwen3.8-flash-next-copy-3")
  })

  test("a backend no catalogue entry names falls back to the bare model id", () => {
    const groups = groupSchedulerByModel(
      [device({ deviceKey: "provider/retired-box", inFlightBatch: ["ses_owner"] })],
      () => undefined,
      () => undefined,
    )
    expect(groups[0]!.key).toBe(UNRESOLVED_MODEL)
    expect(groups[0]!.entries[0]).toMatchObject({
      deviceKey: "provider/retired-box",
      deviceLabel: "retired-box",
    })
  })
})
describe("naming a device key for a person", () => {
  test("a device key prints its model, never the gateway that serves it", () => {
    expect(modelLabelForDeviceKey("192-168-178-40-8010-v1/qwen3.8-flash-next")).toBe("qwen3.8-flash-next")
    expect(modelLabelForDeviceKey("zen-go-v1/longcat-2.5-preview-free")).toBe("longcat-2.5-preview-free")
    expect(modelLabelForDeviceKey("provider/qwen/qwen3-8b")).toBe("qwen/qwen3-8b")
  })

  test("a key with no model part is left alone — a declared device id is the operator's own name", () => {
    expect(modelLabelForDeviceKey("spark")).toBe("spark")
    expect(modelLabelForDeviceKey("192-168-178-40-8010")).toBe("192-168-178-40-8010")
    expect(modelLabelForDeviceKey("qwen/")).toBe("qwen/")
  })

  test("the model's catalogue name wins there, and the bare model id is the fallback", () => {
    const catalogue = (ref: { readonly providerID: string; readonly id: string }) =>
      ref.id === "qwen3.8-flash-next" ? { name: "Qwen 3.8 Flash Next" } : undefined
    expect(placementForDeviceKey("192-168-178-40-8010-v1/qwen3.8-flash-next", catalogue)).toEqual({
      modelKey: "192-168-178-40-8010-v1/qwen3.8-flash-next",
      label: "Qwen 3.8 Flash Next",
    })
  })

  test("an unnamed model, an unknown model and a key that is no model at all", () => {
    expect(placementForDeviceKey("spark/qwen3", () => ({}))).toEqual({ modelKey: "spark/qwen3", label: "qwen3" })
    expect(placementForDeviceKey("spark/qwen3", () => ({ name: "  " }))).toEqual({
      modelKey: "spark/qwen3",
      label: "qwen3",
    })
    expect(placementForDeviceKey("spark/qwen3", () => undefined)).toBeUndefined()
    expect(placementForDeviceKey("spark", () => ({ name: "irrelevant" }))).toBeUndefined()
  })
})

describe("liveModelKeyBySession", () => {
  test("names the model a turn is ACTUALLY on, keyed for the catalog", () => {
    const placed = liveModelKeyBySession(
      [
        device({
          deviceKey: "local/alpha",
          inFlightBatch: ["worker"],
          waiting: ["queued"],
        }),
        device({ deviceKey: "local/beta", inFlightInteractive: ["watcher"] }),
      ],
      (deviceKey) => placementForDeviceKey(deviceKey, () => ({})),
    )
    expect(placed.get("worker")).toBe("local:alpha")
    expect(placed.get("queued")).toBe("local:alpha")
    expect(placed.get("watcher")).toBe("local:beta")
  })

  test("a backend the app cannot name claims nothing, so the caller keeps its assignment", () => {
    const placed = liveModelKeyBySession(
      [device({ deviceKey: "spark", inFlightBatch: ["a"] }), device({ deviceKey: "local/gamma", inFlightBatch: ["b"] })],
      (deviceKey) => placementForDeviceKey(deviceKey, () => undefined),
    )
    expect(placed.has("a")).toBe(false)
    expect(placed.has("b")).toBe(false)
  })

  test("an empty snapshot names nothing", () => {
    expect(liveModelKeyBySession([], () => undefined).size).toBe(0)
  })
})

describe("groupSchedulerByModel — seeded assignments", () => {
  test("an assigned model with nothing in flight is shown as an EMPTY group", () => {
    const assigned = [
      { modelKey: "local/beta", label: "Beta", officers: ["beholder"], state: "generating" },
      { modelKey: "local/alpha", label: "Alpha", officers: ["alchemist"], state: "idle" },
    ] as const
    const groups = groupSchedulerByModel(
      [device({ deviceKey: "local/beta", inFlightBatch: ["b"] })],
      () => ref("Beta"),
      (deviceKey) => placementForDeviceKey(deviceKey, () => ({})),
      assigned,
    )
    const byKey = Object.fromEntries(groups.map((entry) => [entry.key, entry]))
    expect(byKey["local/beta"]!.entries.map((entry) => entry.id)).toEqual(["b"])
    expect(byKey["local/beta"]!.deviceKeys).toEqual(["local/beta"])
    expect(byKey["local/alpha"]).toMatchObject({
      label: "Alpha",
      entries: [],
      inFlight: 0,
      substituted: 0,
      officers: ["alchemist"],
      state: "idle",
    })
    expect(byKey["local/alpha"]!.deviceKeys).toEqual([])
    expect(groups.at(-1)!.key).toBe("local/alpha")
  })

  test("a seed for a model a device already produced is not a second row", () => {
    const groups = groupSchedulerByModel(
      [device({ deviceKey: "local/alpha", inFlightBatch: ["a"] })],
      () => ref("Alpha"),
      (deviceKey) => placementForDeviceKey(deviceKey, () => ({})),
      [{ modelKey: "local/alpha", label: "Alpha", officers: ["alchemist"], state: "generating" }],
    )
    expect(groups).toHaveLength(1)
    expect(groups[0]!.entries).toHaveLength(1)
  })
})
