import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { SchedulerModelView } from "@novaclaw/core/model/scheduler-model-view"

const agent = (input: Record<string, unknown>) => Schema.decodeUnknownSync(ConfigAgent.Info)(input)

describe("SchedulerModelView.assignedModelRefs", () => {
  test("only RUNNING, unpaused officers with a model contribute", () => {
    const assigned = SchedulerModelView.assignedModelRefs(
      {
        geryon: [agent({ model: "local/alpha" })],
        lacedaemon: [agent({ model: "local/beta" })],
        xenia: [agent({ model: "local/gamma", disabled: true })],
        myron: [agent({})],
      },
      new Set(["geryon", "xenia", "myron"]),
    )
    expect([...assigned]).toEqual(["local/alpha"])
  })

  test("an officer paused through its superior contributes nothing, and one resumed by name does", () => {
    const assigned = SchedulerModelView.assignedModelRefs(
      {
        nova: [agent({ disabled: true })],
        lamprias: [agent({ model: "local/beta" })],
        sopitis: [agent({ model: "local/alpha", superior: "lamprias", disabled: false })],
      },
      new Set(["lamprias", "sopitis"]),
    )
    expect([...assigned]).toEqual(["local/alpha"])
  })

  test("a model named by several running officers appears once", () => {
    const assigned = SchedulerModelView.assignedModelRefs(
      { a: [agent({ model: "local/x" })], b: [agent({ model: "local/x" })] },
      new Set(["a", "b"]),
    )
    expect([...assigned]).toEqual(["local/x"])
  })

  test("an officer the roster does not list contributes nothing", () => {
    expect(
      SchedulerModelView.assignedModelRefs({ ghost: [agent({ model: "local/x" })] }, new Set()),
    ).toEqual(new Set())
  })
})

describe("SchedulerModelView.runningOfficers", () => {
  const session = (over: Partial<Parameters<typeof SchedulerModelView.runningOfficers>[0][number]>) => ({
    agent: "x",
    result: null,
    archived: null,
    executionState: undefined as string | undefined,
    ...over,
  })

  test("a session that was never CLOSED is not the same as an officer that is RUNNING", () => {
    const running = SchedulerModelView.runningOfficers([
      session({ agent: "lamprias", executionState: "busy" }),
      session({ agent: "geryon", executionState: "recovering" }),
      session({ agent: "xenia", executionState: "settled" }),
      session({ agent: "ariadne", executionState: "interrupted" }),
      session({ agent: "nova", executionState: "paused" }),
      session({ agent: "myron", executionState: "failed" }),
    ])
    expect([...running].sort()).toEqual(["geryon", "lamprias"])
  })

  test("a closed or archived session is history, whatever its execution state says", () => {
    const running = SchedulerModelView.runningOfficers([
      session({ agent: "retired", result: "done" }),
      session({ agent: "put-away", archived: 1_700_000_000_000 }),
      session({ agent: null }),
      session({ agent: "fresh" }),
    ])
    expect([...running]).toEqual(["fresh"])
  })
})

describe("SchedulerModelView.assignedModels", () => {
  test("names the officers a model is assigned to, so a row can say WHO and not just 'idle'", () => {
    const assigned = SchedulerModelView.assignedModels(
      {
        geryon: [agent({ model: "local/alpha" })],
        daedalus: [agent({ model: "local/alpha" })],
        lamprias: [agent({ model: "local/beta" })],
        lacedaemon: [agent({ model: "local/beta" })],
        xenia: [agent({ model: "local/gamma", disabled: true })],
        myron: [agent({})],
      },
      new Set(["geryon", "daedalus", "lamprias", "xenia", "myron"]),
    )
    expect([...assigned]).toEqual([
      ["local/alpha", ["daedalus", "geryon"]],
      ["local/beta", ["lamprias"]],
    ])
    expect([...SchedulerModelView.assignedModelRefs({ geryon: [agent({ model: "local/alpha" })] }, new Set(["geryon"]))]).toEqual([
      "local/alpha",
    ])
  })
})
