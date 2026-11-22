import { describe, expect, test } from "bun:test"
import { AgentV2 } from "@novaclaw/core/agent"
import { ConfigAgent } from "@novaclaw/core/config/agent"

const NOT_ON_THE_RECORD: Readonly<Record<string, string>> = {
  variant: "carried inside `model` as `model.variant`",
  nudges: "the Nudges tab reads the settings view of config, which adds the shipped defaults",
  disabled: "projected as `paused`, which also folds in a paused superior",
}

describe("every saved officer setting reaches the screen that edits it", () => {
  test("🔴 each config field is on the officer record, or named here with the place it is read from", () => {
    const record = new Set(Object.keys(AgentV2.Info.fields))
    const missing = Object.keys(ConfigAgent.Info.fields).filter(
      (key) => !record.has(key) && NOT_ON_THE_RECORD[key] === undefined,
    )
    expect({
      missing,
      fix: "add the field to Agent.Info and to applyFields in core/src/config/plugin/agent.ts, or say where the screen reads it",
    }).toEqual({ missing: [], fix: expect.any(String) })
  })

  test("the exclusion list names nothing the config has dropped, and nothing the record already carries", () => {
    const config = new Set(Object.keys(ConfigAgent.Info.fields))
    const record = new Set(Object.keys(AgentV2.Info.fields))
    expect(Object.keys(NOT_ON_THE_RECORD).filter((key) => !config.has(key) || record.has(key))).toEqual([])
  })
})
