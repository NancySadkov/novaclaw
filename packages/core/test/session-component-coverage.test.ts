import { describe, expect, test } from "bun:test"
import { SESSION_CONFIG_FIELD_KEYS } from "@novaclaw/core/session/config-resolve"
import { SessionComponentRegistry } from "@novaclaw/core/session/component-registry"


const EXPOSED: Readonly<Record<string, SessionComponentRegistry.KernelKind>> = {
  device: "device",
  controlBinding: "control_binding",
  priority: "priority",
  permissionMode: "permission_mode",
  quality: "tuning",
  affective: "tuning",
  thinkingBudget: "tuning",
  surgicalEdits: "tuning",
  askBeforeChanges: "tuning",
  safeMode: "tuning",
  contextBudget: "tuning",
  shortChat: "tuning",
  model: "model",
  agent: "agent",
  type: "session_type",
  responder: "responder",
  strict: "strict",
}

const NOT_YET_A_COMPONENT: Readonly<Record<string, string>> = {}

describe("every per-session fact is a component", () => {
  test("each config field is either exposed as a kind or a declared gap — never neither, never both", () => {
    const undeclared: string[] = []
    const both: string[] = []
    for (const key of SESSION_CONFIG_FIELD_KEYS.map(String)) {
      const exposed = key in EXPOSED
      const gap = key in NOT_YET_A_COMPONENT
      if (!exposed && !gap) undeclared.push(key)
      if (exposed && gap) both.push(key)
    }
    expect(undeclared, "a new session component was added without deciding whether it is a kind").toEqual([])
    expect(both).toEqual([])
  })

  test("every field claimed as exposed names a REAL kernel kind", () => {
    const kinds = new Set<string>(SessionComponentRegistry.KERNEL_KIND_NAMES)
    for (const [field, kind] of Object.entries(EXPOSED)) {
      expect(kinds.has(kind), `${field} claims kind "${kind}", which is not in KERNEL_KIND_NAMES`).toBe(true)
    }
  })

  test("🔴 a declared gap that has since become a kind must be MOVED, not left behind", () => {
    const kinds = new Set<string>(SessionComponentRegistry.KERNEL_KIND_NAMES)
    const snake = (value: string) => value.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)
    const stale = Object.keys(NOT_YET_A_COMPONENT).filter((f) => kinds.has(f) || kinds.has(snake(f)))
    void snake
    expect(stale, "these fields now have a component kind — move them to EXPOSED").toEqual([])
  })

  test("⛔ the gap ledger shrinks only", () => {
    expect(Object.keys(NOT_YET_A_COMPONENT).length).toBeLessThanOrEqual(0)
  })

  test("`tuning` carries every switch that claims it", () => {
    const claiming = Object.entries(EXPOSED)
      .filter(([, kind]) => kind === "tuning")
      .map(([field]) => field)
      .sort()
    expect(claiming.length).toBe(8)
    expect(Object.keys(SessionComponentRegistry.Tuning.fields).sort()).toEqual(claiming)
  })

  test("the components that are NOT config fields stay reachable", () => {
    for (const kind of ["title", "working_folder", "goal", "plan", "observation"] as const) {
      expect(SessionComponentRegistry.KERNEL_KIND_NAMES).toContain(kind)
    }
  })
})
