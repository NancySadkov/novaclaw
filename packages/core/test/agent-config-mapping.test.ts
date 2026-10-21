import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { stripComments } from "./lib/source-scan"


const CORE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const source = stripComments(readFileSync(path.join(CORE, "src", "config", "plugin", "agent.ts"), "utf8"))

const APPLIED = "src/config/plugin/agent.ts"

const CONSUMED: Record<string, { readonly reader: string; readonly why: string }> = {
  model: { reader: APPLIED, why: "parsed into `agent.model` as {providerID, id} — a shape change, not a copy" },
  variant: { reader: APPLIED, why: "folded into `agent.model.variant`, which only exists once a model does" },
  permissions: { reader: APPLIED, why: "PUSHED onto the ruleset, never assigned — order is the whole semantics" },
  disabled: {
    reader: "src/agent.ts",
    why:
      "PAUSES the agent: `effectivePausedFromStored` folds it with the reporting line, true pauses, false is a " +
      "resume by name that outranks a paused superior, and the roster takes its `paused` from that one answer",
  },
  nudges: {
    reader: "src/nudge-service.ts",
    why: "read directly from the agent config store by NudgeService; harness config, not an AgentV2 record field",
  },
  adhocTools: {
    reader: "src/adhoc-tools/guidance.ts",
    why: "read by the ad-hoc guidance reader; officer recipes reach only that officer's prompt, not the roster",
  },
  unansweredMessageNudges: {
    reader: "src/session/colleague-stall.ts",
    why: "read by the colleague stall sweep; a messaging posture, not an AgentV2 record field",
  },
  colleagueMessageIntervalMinutes: {
    reader: "src/session/colleague-handoff.ts",
    why: "read by colleague hand-off; a messaging cadence, not an AgentV2 record field",
  },
  stuckCompactionThreshold: {
    reader: "src/nudge-service.ts",
    why: "read by the stuck detector; a threshold, not an AgentV2 record field",
  },
}

describe("no config field is silently dropped on the way to the agent record", () => {
  test("every key is either assigned or listed as consumed, with a reason", () => {
    const missing = Object.keys(ConfigAgent.Info.fields).filter((key) => {
      if (key in CONSUMED) return false
      return !source.includes(`item.${key} !== undefined`)
    })
    expect(missing).toEqual([])
  })

  test("each consumed key really is handled, just not by assignment", () => {
    for (const [key, { reader }] of Object.entries(CONSUMED))
      expect({
        key,
        declared: key in ConfigAgent.Info.fields,
        handled: stripComments(readFileSync(path.join(CORE, reader), "utf8")).includes(`.${key}`),
      }).toEqual({
        key,
        declared: true,
        handled: true,
      })
  })

  test("NEGATIVE CONTROL: the detector recognises an unmapped field", () => {
    expect(source.includes("item.nosuchfield !== undefined")).toBe(false)
    expect(source.includes("item.directory !== undefined")).toBe(true)
  })
})
