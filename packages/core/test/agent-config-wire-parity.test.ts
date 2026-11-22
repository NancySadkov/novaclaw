import { expect, test } from "bun:test"
import { Agent } from "@novaclaw/schema/agent"
import { ConfigAgent } from "@novaclaw/core/config/agent"

const OFF_THE_WIRE: Record<string, string> = {
  variant: "travels inside model.variant",
  nudges: "applied by the nudge scheduler, never shown as an agent field",
  disabled: "removes the agent instead of describing it",
}

test("every saved agent setting reaches the app, so a settings screen never shows a value the server does not run", () => {
  const wire = new Set(Object.keys(Agent.Info.fields))
  const missing = Object.keys(ConfigAgent.Info.fields).filter((field) => !wire.has(field) && !(field in OFF_THE_WIRE))
  expect(missing).toEqual([])
  for (const field of Object.keys(OFF_THE_WIRE)) expect(Object.keys(ConfigAgent.Info.fields)).toContain(field)
})
