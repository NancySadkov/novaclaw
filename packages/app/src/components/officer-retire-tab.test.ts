import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { stripComments } from "@novaclaw/core/test/source-scan"

const here = dirname(fileURLToPath(import.meta.url))

const slice = (file: string, from: string, to: string) => {
  const stripped = stripComments(readFileSync(join(here, file), "utf8"), file)
  const start = stripped.indexOf(from)
  expect(start, `${file} no longer contains ${from}`).toBeGreaterThan(-1)
  const end = stripped.indexOf(to, start)
  expect(end, `${file} no longer contains ${to} after ${from}`).toBeGreaterThan(start)
  return stripped.slice(start, end)
}

const settings = () => slice("officer-settings-screen.tsx", "agentConfig.retiredTitle", "props.onDismiss()")
const roster = () => slice("../pages/contacts.tsx", "current.sdk.client.v2.agent.remove", "await refetchAgents()")

describe("retiring a colleague", () => {
  test("the settings door closes the tab by the AGENT", () => {
    expect(settings()).toContain("tabs.closeAgentTab(retiredKey, id)")
  })

  test("the roster door closes the tab by the AGENT too", () => {
    expect(roster()).toContain("closeAgentTab(")
  })

  test("neither door re-derives a session id to close by", () => {
    for (const door of [settings(), roster()]) {
      expect(door).not.toContain("chatFor(")
      expect(door).not.toContain("listSessions(")
      expect(door).not.toContain("closeSessionTab(")
    }
  })

  test("the guard can still fail — a comment must not be able to satisfy it", () => {
    const specimen = "const id = props.agentID\n// chatFor(id)\n/* listSessions(id) */\ntabs.closeAgentTab(key, id)\n"
    const stripped = stripComments(specimen, "officer-settings-screen.tsx")
    expect(stripped).not.toContain("chatFor(")
    expect(stripped).not.toContain("listSessions(")
    expect(stripped).toContain("tabs.closeAgentTab(key, id)")
  })
})
