import { describe, expect, test } from "bun:test"
import { AgentDefaults } from "@novaclaw/core/session/agent-defaults"
import { EFFECTIVE_CONFIG_DEFAULTS } from "@novaclaw/core/session/config-resolve"
import type { ConfigAgent } from "@novaclaw/core/config/agent"


const agent = (over: Record<string, unknown>) => over as unknown as ConfigAgent.Info

describe("the colleague's model", () => {
  test("a declared model becomes the chat's model, parsed into a REF", () => {
    const folded = AgentDefaults.fold(EFFECTIVE_CONFIG_DEFAULTS, agent({ model: "spark-holo/holo3.1" }))
    expect(folded.model).toEqual({ providerID: "spark-holo", id: "holo3.1" })
  })

  test("a model id containing a slash keeps it — only the FIRST segment is the provider", () => {
    const folded = AgentDefaults.fold(EFFECTIVE_CONFIG_DEFAULTS, agent({ model: "endpoint-a/hf.co/unsloth/Qwen3.6" }))
    expect(folded.model).toEqual({ providerID: "endpoint-a", id: "hf.co/unsloth/Qwen3.6" })
  })

  test("a declared variant rides with it", () => {
    const folded = AgentDefaults.fold(EFFECTIVE_CONFIG_DEFAULTS, agent({ model: "a/b", variant: "thinking" }))
    expect(folded.model).toEqual({ providerID: "a", id: "b", variant: "thinking" })
  })

  test("no model declared leaves the base alone — the instance default still applies", () => {
    expect(AgentDefaults.fold(EFFECTIVE_CONFIG_DEFAULTS, agent({ title: "Bookkeeper" })).model).toBeUndefined()
  })

  test("an EMPTY model string is not a declaration", () => {
    expect(AgentDefaults.fold(EFFECTIVE_CONFIG_DEFAULTS, agent({ model: "  " })).model).toBeUndefined()
  })
})

describe("who declared what", () => {
  test("every field the fold CHANGES is one declaredBy reports", () => {
    const colleague = agent({
      model: "spark-holo/holo3.1",
      permissionMode: "plan",
      shortChat: true,
      strict: { enabled: true },
      reasoningBudget: 0,
      maxToolTimeoutMs: 90_000,
      contextBudget: false,
      surgicalEdits: true,
      introspection: true,
      quality: true,
      affective: true,
      tools: { bash: false },
      adhocTools: [],
    })
    const folded = AgentDefaults.fold(EFFECTIVE_CONFIG_DEFAULTS, colleague)
    const changed = Object.keys(folded).filter(
      (key) =>
        JSON.stringify((folded as unknown as Record<string, unknown>)[key]) !==
        JSON.stringify((EFFECTIVE_CONFIG_DEFAULTS as unknown as Record<string, unknown>)[key]),
    )
    expect([...AgentDefaults.declaredBy(colleague)].sort()).toEqual(changed.sort())
  })

  test("a colleague that declares nothing authored nothing", () => {
    expect(AgentDefaults.declaredBy(agent({ title: "Auditor" }))).toEqual([])
    expect(AgentDefaults.declaredBy(undefined)).toEqual([])
  })

  test("an empty model string is not authorship", () => {
    expect(AgentDefaults.declaredBy(agent({ model: "  " }))).toEqual([])
  })
})

describe("a colleague's standing choices", () => {
  test("declared fields become the baseline its chats start from", () => {
    const folded = AgentDefaults.fold(
      EFFECTIVE_CONFIG_DEFAULTS,
      agent({ permissionMode: "plan", strict: { enabled: true } }),
    )
    expect(folded.permissionMode).toBe("plan")
    expect(folded.strict).toEqual({ enabled: true })
  })

  test("an undeclared field leaves the base alone — absent means INHERIT", () => {
    const folded = AgentDefaults.fold(EFFECTIVE_CONFIG_DEFAULTS, agent({ strict: { enabled: true } }))
    expect(folded.permissionMode).toBe(EFFECTIVE_CONFIG_DEFAULTS.permissionMode)
  })

  test("no colleague at all is the shipped baseline, not an empty object", () => {
    expect(AgentDefaults.fold(EFFECTIVE_CONFIG_DEFAULTS, undefined)).toEqual({ ...EFFECTIVE_CONFIG_DEFAULTS })
  })

  test("only the standing WORK choices are declarable", () => {
    expect([...AgentDefaults.DECLARABLE].sort()).toEqual([
      "adhocTools",
      "affective",
      "contextBudget",
      "maxToolTimeoutMs",
      "noSubstitute",
      "permissionMode",
      "quality",
      "reasoningBudget",
      "schedulerSliceMinutes",
      "shortChat",
      "strict",
      "surgicalEdits",
      "tools",
    ])
    const folded = AgentDefaults.fold(
      EFFECTIVE_CONFIG_DEFAULTS,
      agent({ thinkingBudget: false, permissionMode: "plan" }),
    )
    expect(folded.thinkingBudget).toBe(EFFECTIVE_CONFIG_DEFAULTS.thinkingBudget)
  })

  test("declaredBy reports what the colleague actually set", () => {
    expect(AgentDefaults.declaredBy(agent({ strict: { enabled: true }, title: "Bookkeeper" }))).toEqual(["strict"])
    expect(AgentDefaults.declaredBy(undefined)).toEqual([])
  })

  test("reasoning budget inherits from the model unless the officer overrides it, including zero", () => {
    expect(AgentDefaults.fold(EFFECTIVE_CONFIG_DEFAULTS, agent({})).reasoningBudget).toBeUndefined()
    expect(AgentDefaults.fold(EFFECTIVE_CONFIG_DEFAULTS, agent({ reasoningBudget: 0 })).reasoningBudget).toBe(0)
    expect(AgentDefaults.fold(EFFECTIVE_CONFIG_DEFAULTS, agent({ reasoningBudget: 2048 })).reasoningBudget).toBe(2048)
  })

  test("tool deadline is inherited by the officer's spawned workers", () => {
    expect(AgentDefaults.fold(EFFECTIVE_CONFIG_DEFAULTS, agent({})).maxToolTimeoutMs).toBeUndefined()
    expect(AgentDefaults.fold(EFFECTIVE_CONFIG_DEFAULTS, agent({ maxToolTimeoutMs: 90_000 })).maxToolTimeoutMs).toBe(
      90_000,
    )
  })

  test("full Strict detail folds as one standing choice", () => {
    const folded = AgentDefaults.fold(
      EFFECTIVE_CONFIG_DEFAULTS,
      agent({ strict: { enabled: true, attempts: 3, wallMinutes: 20, verification: false, executionTokens: 16384 } }),
    )
    expect(folded.strict).toEqual({
      enabled: true,
      attempts: 3,
      wallMinutes: 20,
      verification: false,
      executionTokens: 16384,
    })
  })

  test("bool-or-struct harness stances split - the stance stays boolean, detail rides its own key", () => {
    const fromBool = AgentDefaults.fold(EFFECTIVE_CONFIG_DEFAULTS, agent({ affective: true }))
    expect(fromBool.affective).toBe(true)
    expect(fromBool.affectiveDetail).toBeUndefined()
    const fromStruct = AgentDefaults.fold(
      EFFECTIVE_CONFIG_DEFAULTS,
      agent({ affective: { enabled: true, temperature: 0.4 } }),
    )
    expect(fromStruct.affective).toBe(true)
    expect(fromStruct.affectiveDetail).toEqual({ temperature: 0.4 })
  })

  test("detail without a stance inherits the stance but keeps the detail", () => {
    const colleague = agent({ affective: { temperature: 0.4 } })
    const folded = AgentDefaults.fold(EFFECTIVE_CONFIG_DEFAULTS, colleague)
    expect(folded.affective).toBeUndefined()
    expect(folded.affectiveDetail).toEqual({ temperature: 0.4 })
    expect(AgentDefaults.declaredBy(colleague)).toEqual(["affectiveDetail"])
  })

  test("the tool horizon and recipe delivery fold as officer data", () => {
    const folded = AgentDefaults.fold(
      EFFECTIVE_CONFIG_DEFAULTS,
      agent({
        tools: { bash: false, read: true },
        adhocTools: [{ name: "deploy", description: "Ship it", manual: "run ./ship" }],
      }),
    )
    expect(folded.tools).toEqual({ bash: false, read: true })
    expect(folded.adhocTools).toEqual([{ name: "deploy", description: "Ship it", manual: "run ./ship" }])
  })

  test("an officer that declares no delivery leaves the base alone", () => {
    const folded = AgentDefaults.fold(EFFECTIVE_CONFIG_DEFAULTS, agent({ title: "Bookkeeper" }))
    expect(folded.tools).toBeUndefined()
    expect(folded.adhocTools).toBeUndefined()
  })
})

describe("the colleague sits UNDER the folder", () => {

  test("the four restored officer toggles are real session defaults", () => {
    const folded = AgentDefaults.fold(
      EFFECTIVE_CONFIG_DEFAULTS,
      agent({ contextBudget: false, surgicalEdits: true, quality: true, affective: true }),
    )
    expect(folded).toMatchObject({
      contextBudget: false,
      surgicalEdits: true,
      quality: true,
      affective: true,
    })
  })
})
