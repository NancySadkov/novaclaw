import { describe, expect, test } from "bun:test"
import { NovaHealth } from "@novaclaw/core/nova-health"

const ok = (id: string): NovaHealth.Signal => ({ id, label: id, status: "ok" })

describe("NovaHealth.worst — unknown is not a tick", () => {
  test("all ok is ok", () => {
    expect(NovaHealth.worst([ok("a"), ok("b")])).toBe("ok")
  })

  test("one unknown beats every ok", () => {
    expect(NovaHealth.worst([ok("a"), { id: "b", label: "b", status: "unknown" }])).toBe("unknown")
  })

  test("warning and problem both outrank unknown", () => {
    const unknown: NovaHealth.Signal = { id: "u", label: "u", status: "unknown" }
    expect(NovaHealth.worst([unknown, { id: "w", label: "w", status: "warning" }])).toBe("warning")
    expect(NovaHealth.worst([unknown, { id: "p", label: "p", status: "problem" }])).toBe("problem")
  })

  test("no signals at all is unknown, never ok", () => {
    expect(NovaHealth.worst([])).toBe("unknown")
  })
})

describe("NovaHealth.headline", () => {
  test("says everything is healthy only when it is", () => {
    expect(NovaHealth.headline([ok("a")])).toContain("healthy")
  })

  test("an unknown headline admits the board is INCOMPLETE rather than reassuring", () => {
    const line = NovaHealth.headline([ok("a"), { id: "b", label: "b", status: "unknown" }])
    expect(line).toContain("incomplete")
    expect(line).not.toContain("healthy")
  })

  test("counts what needs attention, singular and plural", () => {
    const problem: NovaHealth.Signal = { id: "p", label: "p", status: "problem" }
    expect(NovaHealth.headline([problem])).toBe("1 thing needs attention.")
    expect(NovaHealth.headline([problem, { ...problem, id: "q" }])).toBe("2 things need attention.")
  })
})

describe("mapping each subsystem's vocabulary", () => {
  test("pressure floor is a problem and names an action a person can take", () => {
    const signal = NovaHealth.fromPressure({ level: "floor", detail: "13 900 MB of 45 800 MB committed" })
    expect(signal.status).toBe("problem")
    expect(signal.action).toContain("Close some applications")
    expect(signal.action).not.toContain("Pressure")
  })

  test("pressure unknown stays unknown — it does not become ok or a problem", () => {
    expect(NovaHealth.fromPressure({ level: "unknown" }).status).toBe("unknown")
    expect(NovaHealth.fromPressure({ level: "unknown" }).action).toBeUndefined()
  })

  test("a damaged store is a problem, and the action says nothing is deleted", () => {
    const signal = NovaHealth.fromDatabase({ status: "damaged", detail: "malformed" })
    expect(signal.status).toBe("problem")
    expect(signal.action).toContain("without deleting")
  })

  test("a blocked provider is a warning with no action", () => {
    const signal = NovaHealth.fromProvider({ name: "spark", verdict: "blocked" })
    expect(signal.status).toBe("warning")
    expect(signal.action).toBeUndefined()
    expect(signal.detail).toContain("Offline mode")
  })

  test("an unreachable provider is a problem and points at the endpoint", () => {
    const signal = NovaHealth.fromProvider({ name: "spark", verdict: "unreachable" })
    expect(signal.status).toBe("problem")
    expect(signal.action).toContain("endpoint")
  })

  test("a stopped scheduler is a problem; a readable running one is ok", () => {
    expect(NovaHealth.fromScheduler("unavailable").status).toBe("problem")
    expect(NovaHealth.fromScheduler("ready").status).toBe("ok")
    expect(NovaHealth.fromScheduler(undefined).status).toBe("unknown")
    expect(NovaHealth.fromScheduler("starting").status).toBe("unknown")
    expect(NovaHealth.fromScheduler("idle").status).toBe("unknown")
    expect(NovaHealth.fromScheduler("unavailable").detail).toContain("scheduled work")
  })

})

describe("a whole board", () => {
  test("one unreadable probe keeps the board honest even when nothing is wrong", () => {
    const board = [
      NovaHealth.fromPressure({ level: "ok" }),
      NovaHealth.fromDatabase({ status: "ok" }),
      NovaHealth.fromScheduler("ready"),
      NovaHealth.fromModel({ name: undefined, tools: undefined }),
    ]
    expect(NovaHealth.worst(board)).toBe("unknown")
    expect(NovaHealth.headline(board)).toContain("incomplete")
  })

  test("every non-ok row either carries an action or a reason it has none", () => {
    const board = [
      NovaHealth.fromPressure({ level: "floor" }),
      NovaHealth.fromDatabase({ status: "damaged" }),
      NovaHealth.fromProvider({ name: "spark", verdict: "unreachable" }),
      NovaHealth.fromProvider({ name: "cloud", verdict: "blocked" }),
      NovaHealth.fromScheduler("unavailable"),
    ]
    for (const signal of board.filter((s) => s.status !== "ok"))
      expect(signal.action !== undefined || signal.detail !== undefined).toBe(true)
  })
})

describe("fromModel — declared capability, and it says so", () => {
  test("a tool-capable model is ok", () => {
    expect(NovaHealth.fromModel({ name: "holo3.1", tools: true }).status).toBe("ok")
  })

  test("a model without tool support is a problem, in plain terms", () => {
    const signal = NovaHealth.fromModel({ name: "tiny-chat", tools: false })
    expect(signal.status).toBe("problem")
    expect(signal.detail).toContain("cannot read files or run commands")
    expect(signal.action).toContain("Settings")
  })

  test("no model selected is unknown, with the obvious action", () => {
    const signal = NovaHealth.fromModel({ name: undefined, tools: undefined })
    expect(signal.status).toBe("unknown")
    expect(signal.action).toContain("Choose a model")
  })

  test("a declared-capable model is ok even though behaviour varies", () => {
    expect(NovaHealth.fromModel({ name: "holo3.1", tools: true }).detail).toBe("holo3.1")
  })
})

describe("NovaHealth.fromCapability — the generic edge row", () => {
  test("names the feature in words and points at the repair surface", () => {
    const signal = NovaHealth.fromCapability("messenger-login")
    expect(signal.status).toBe("problem")
    expect(signal.id).toBe("capability:messenger-login")
    expect(signal.label).toContain("messenger login")
    expect(signal.action).toContain("Debug")
    expect(signal.detail).toContain("rest of NovaClaw is unaffected")
  })

  test("edges with a purpose-built row are excluded, so one fault is never two rows", () => {
    expect(NovaHealth.NAMED_CAPABILITY_ROWS.has("memory")).toBe(false)
    expect(NovaHealth.NAMED_CAPABILITY_ROWS.has("schedule-scheduler")).toBe(true)
    expect(NovaHealth.NAMED_CAPABILITY_ROWS.has("messenger")).toBe(false)
  })

  test("a down optional feature drags the board to problem", () => {
    const board = [NovaHealth.fromScheduler("ready"), NovaHealth.fromCapability("local-model")]
    expect(NovaHealth.worst(board)).toBe("problem")
  })
})

test("🔴 unreadable stored secrets are a PROBLEM with a named repair", () => {
  const signal = NovaHealth.fromCredentials({ unreadable: 2, notice: "2 stored secrets cannot be read." })
  expect(signal.status).toBe("problem")
  expect(signal.detail).toContain("2 stored secrets")
  expect(signal.action).toContain("identity backup")
})

test("a healthy instance reports the row as ok, with nothing to do", () => {
  const signal = NovaHealth.fromCredentials({ unreadable: 0 })
  expect(signal.status).toBe("ok")
  expect(signal.action).toBeUndefined()
  expect(signal.detail).toBeUndefined()
})