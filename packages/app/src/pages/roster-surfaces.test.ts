import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"


const read = (...parts: string[]) => fs.readFileSync(path.join(import.meta.dir, ...parts), "utf8")

describe("no page owns a second, uncaught roster fetch", () => {
  test("🔴 the composer reads the server context's shared roster", () => {
    const source = read("session", "composer", "session-composer-controls.ts")
    expect(source).toContain("rosterCtx()?.agents.list()")
    expect(source).not.toContain("listAgents(")
  })
})

describe("a rename made from a CHAT", () => {
  const source = read("agent-settings.tsx")

  test("🔴 the addressable officer screen refreshes the shared roster on save", () => {
    expect(source).toContain("agents.refetch()")
  })
})

describe("hiring off a roster we could not read", () => {
  test("🔴 Hire is disabled on a roster ERROR, not only while loading", () => {
    const source = read("contacts.tsx")
    expect(source).toContain("disabled={hiring() || agentsLoading() || agentsError() !== undefined}")
  })

  test("…and the error state is actually derived, not assumed", () => {
    expect(read("contacts.tsx")).toContain("const agentsError = () => ctx()?.agents.error()")
  })
})

describe("clone is available on every Contacts card", () => {
  test("the officer card wires its clone action", () => {
    const source = read("contacts.tsx")
    expect(source).toContain("onClone: () => void cloneColleague(view.id)")
    expect(source).toContain("<ContactRow {...row} />")
    expect(source).toContain("<SortableContactRow")
    expect(source).toContain('data-action="contacts-clone"')
    expect(source).toContain("cloneAgent({")
  })
})
