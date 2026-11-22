import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { ColleagueNote } from "@novaclaw/core/session/colleague-note"
import { ColleagueTool } from "@novaclaw/core/tool/colleague"
import { SessionOrigin } from "@novaclaw/core/session/origin"
import type { AgentV2 } from "@novaclaw/core/agent"


const agent = (over: { id: string } & Partial<Omit<AgentV2.Info, "id">>): AgentV2.Info =>
  ({ mode: "primary", hidden: false, request: { headers: {}, body: {} }, permissions: [], ...over }) as never

describe("who can be addressed", () => {
  const roster = [
    agent({ id: "nova", name: "Nova", title: "Chief Executive" }),
    agent({ id: "theron", name: "Theron", title: "Bookkeeper" }),
    agent({ id: "general", mode: "subagent" }),
    agent({ id: "title", hidden: true }),
  ]

  test("colleagues only — never the nameless staff, never the machinery", () => {
    expect(ColleagueTool.addressable(roster, "nova").map((a) => String(a.id))).toEqual(["theron"])
  })

  test("never yourself", () => {
    expect(ColleagueTool.addressable(roster, "theron").map((a) => String(a.id))).toEqual(["nova"])
  })

  test("🔴 build and plan are NOT colleagues, whatever their mode says", () => {
    const postures = [
      agent({ id: "build", name: "Builder", title: "Task agent", mode: "primary" }),
      agent({ id: "plan", name: "Planner", title: "Planning agent", mode: "primary" }),
    ]
    expect(ColleagueTool.addressable(postures, "nova")).toEqual([])
    expect(ColleagueTool.formatRoster(ColleagueTool.addressable(postures, "nova"), "nova")).toContain(
      "no colleagues yet",
    )
  })

  test("Chat stays out of the tool roster and the human owner is addressable", () => {
    const notOfficers = [
      agent({ id: "xenia", name: "Xenia", title: "Companion", kind: "chat" }),
      agent({ id: "mirror", name: "Mirror", title: "Companion", kind: "chat" }),
      agent({ id: "owner", name: "Owner", title: "Instance Operator", kind: "human" }),
    ]
    expect(ColleagueTool.addressable(notOfficers, "nova").map((item) => String(item.id))).toEqual(["owner"])
  })

  test("…and the control: a full officer of the same kinds is still addressable", () => {
    const officer = agent({ id: "daedalus", name: "Daedalus", title: "Engineer" })
    expect(ColleagueTool.addressable([officer], "nova").map((a) => String(a.id))).toEqual(["daedalus"])
  })

  test("⭐ the catalogue filters by the kernel's own roster predicate", () => {
    const source = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "tool", "colleague.ts"),
      "utf8",
    )
    const body = source.slice(
      source.indexOf("export const addressable"),
      source.indexOf("/**", source.indexOf("export const addressable")),
    )
    expect(body).toContain("AgentV2.isColleague(agent)")
    expect(body).not.toContain('agent.mode !== "subagent"')
    expect(body).not.toContain("!agent.hidden")
  })
})

describe("what the roster looks like to a model routing work", () => {
  test("🔴 one line per colleague: the name, and the job — never the internal id", () => {
    const listing = ColleagueTool.formatRoster(
      [{ id: "agt_0f3a9c", name: "Theron", title: "Bookkeeper", description: "Owns the ledger" }],
      "nova",
    )
    expect(listing).toBe("Theron - Bookkeeper")
    expect(listing).not.toContain("agt_")
  })

  test("🔴 the duplication the owner pasted is gone, from either end", () => {
    const listing = ColleagueTool.formatRoster(
      [{ id: "geryon", name: "Geryon", title: "Engineer", description: "Geryon, Engineer." }],
      "nova",
    )
    expect(listing).toBe("Geryon - Engineer")
    expect(listing).not.toContain("Geryon, Engineer.")
    expect(listing.match(/Engineer/g)).toHaveLength(1)
  })

  test("a job title is the only thing after the name — no description column survives", () => {
    const listing = ColleagueTool.formatRoster(
      [{ id: "myron", name: "Myron", title: "Artist", description: "Composition, colour, type." }],
      "nova",
    )
    expect(listing).toBe("Myron - Artist")
    expect(listing).not.toContain("Composition")
  })

  test("a colleague with NO title is listed by name alone, and by id only when it has no name", () => {
    expect(ColleagueTool.formatRoster([{ id: "build", name: "Builder" }], "nova")).toBe("Builder")
    expect(ColleagueTool.formatRoster([{ id: "build" }], "nova")).toBe("build")
    expect(ColleagueTool.formatRoster([{ id: "build", name: "Builder", title: "   " }], "nova")).toBe("Builder")
  })

  test("an empty roster says what to do instead of returning nothing", () => {
    expect(ColleagueTool.formatRoster([], "nova")).toContain("no colleagues yet")
  })

  test("🔴 a PAUSED colleague is marked, not hidden", () => {
    const listing = ColleagueTool.formatRoster([{ id: "wren", name: "Wren", paused: true }], "nova")
    expect(listing).toBe("Wren · PAUSED (set aside; cannot answer until resumed)")
  })

  test("…and HIDING one would be worse than listing it", () => {
    const listing = ColleagueTool.formatRoster(
      [
        { id: "wren", name: "Wren", paused: true },
        { id: "edda", name: "Edda" },
      ],
      "nova",
    )
    expect(listing.split("\n")).toHaveLength(2)
  })

  test("an ACTIVE colleague carries no state marker", () => {
    expect(ColleagueTool.formatRoster([{ id: "edda", name: "Edda" }], "nova")).not.toContain("PAUSED")
  })
})

describe("what a model sees when it inspects a colleague", () => {
  test("identity keeps the portrait as media instead of JSON text", () => {
    expect(
      ColleagueTool.toModelOutput({
        ok: true,
        message: "Edda's portrait is attached.",
        portrait: { mime: "image/png", data: "aW1hZ2U=", hash: "b".repeat(64) },
      } as never),
    ).toEqual([
      { type: "text", text: "Edda's portrait is attached." },
      { type: "file", data: "aW1hZ2U=", mime: "image/png", name: "colleague-portrait" },
    ])
  })
})

describe("who may staff the organization", () => {
  test("only the CEO hires and retires", () => {
    expect(ColleagueTool.mayStaff("nova")).toBe(true)
    expect(ColleagueTool.mayStaff("theron")).toBe(false)
    expect(ColleagueTool.mayStaff("")).toBe(false)
  })
})

describe("what the receiver is told about who is asking", () => {
  test("a PEER is a colleague, not a parent", () => {
    const header = SessionOrigin.modelHeader({ via: "agent", sessionID: "ses_1", label: "nova", relation: "peer" })
    expect(header).toContain("colleague")
    expect(header).toContain("own judgement")
    expect(header).not.toContain("parent")
  })

  test("a delegation still reads as one", () => {
    const header = SessionOrigin.modelHeader({ via: "agent", sessionID: "ses_1", label: "build" })
    expect(header).toContain("parent agent session")
    expect(header).toContain("delegated task")
  })

  test("the transcript badge names WHO and in what capacity", () => {
    expect(SessionOrigin.badge({ via: "agent", sessionID: "ses_1", relation: "peer", label: "doriel" })).toMatchObject({
      label: "doriel asked",
      tone: "agent",
    })
    expect(SessionOrigin.badge({ via: "agent", sessionID: "ses_1", label: "nova" })).toMatchObject({
      label: "nova delegated",
    })
    expect(SessionOrigin.badge({ via: "agent", sessionID: "ses_1", relation: "peer" })).toMatchObject({
      label: "a colleague asked",
      tone: "agent",
    })
    expect(SessionOrigin.badge({ via: "agent", sessionID: "ses_1" })).toMatchObject({
      label: "a parent agent delegated",
    })
  })
})

describe("the hand-off result promises the answer AND forbids waiting", () => {
  const source = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "tool", "colleague.ts"),
    "utf8",
  )

  test("both delivery outcomes say the answer comes back here", () => {
    expect((source.match(/arrive HERE|arrive here/g) ?? []).length).toBe(2)
  })

  test("all three delivery outcomes forbid waiting for it", () => {
    expect((source.match(/[Dd]o (?:NOT|not) wait/g) ?? []).length).toBe(3)
  })

  test("NEGATIVE CONTROL: the reader would notice if the sentences went away", () => {
    expect(/arrive HERE/.test("Left it with theron. Their answer will arrive HERE as a message.")).toBe(true)
    expect(/arrive HERE|arrive here/.test("Left it with theron, in their own chat.")).toBe(false)
  })
})

describe("a delivered peer message says how to answer it", () => {
  test("a question names the tool, the op and the recipient", () => {
    const note = ColleagueNote.compose({ message: "Where is the ledger?", from: "doriel", turn: "ask" })
    expect(note).toContain("Where is the ledger?")
    expect(note).toContain("`colleague`")
    expect(note).toContain('op "ask"')
    expect(note).toContain('colleague "doriel"')
    expect(note).toContain("not waiting")
  })

  test("an ANSWER stops the exchange instead of inviting another", () => {
    const note = ColleagueNote.compose({ message: "Behind the clock.", from: "aris", turn: "answer" })
    expect(note).toContain("ANSWER")
    expect(note).toContain("Nothing further is expected")
    expect(note).not.toContain('op "ask", colleague "aris"')
  })

  test("the turn is decided by who spoke last, not by the caller", () => {
    expect(ColleagueNote.turnFor({ askedByRecipient: true })).toBe("answer")
    expect(ColleagueNote.turnFor({ askedByRecipient: false })).toBe("ask")
  })

  test("the colleague's own words come FIRST — the note is an appendix, not a preamble", () => {
    const note = ColleagueNote.compose({ message: "Two shillings.", from: "aris", turn: "ask" })
    expect(note.indexOf("Two shillings.")).toBe(0)
  })
})

describe("internal colleague delivery is governed by the host org chart", () => {
  const source = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "tool", "colleague.ts"),
    "utf8",
  )
  const groupStart = source.indexOf('input.op === "ask_group"')
  const oneStart = source.indexOf("const target = idOf(input.colleague)", groupStart)
  const branch = source.slice(groupStart, oneStart)

  test("the ledger's own instrument works", () => {
    expect(branch.length).toBeGreaterThan(500)
    expect(branch).toContain("deliverGroup")
  })

  test("a local group is not denied by an optional permission rule", () => {
    expect(branch).not.toContain("permission.assert")
  })

  test("a one-to-one message is also not denied before host routing", () => {
    expect(source.slice(oneStart, source.indexOf("handoff.deliver({", oneStart))).not.toContain("permission.assert")
  })

  test("colleagues it could not reach are REPORTED, never swallowed", () => {
    expect(branch).toContain("outcome.missing")
  })

  test("the source probe is positioned at the group and one-to-one arms", () => {
    expect(groupStart).toBeGreaterThan(0)
    expect(oneStart).toBeGreaterThan(groupStart)
    expect(branch).toContain("handoff.deliverGroup")
  })
})
