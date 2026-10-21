import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

import { Message } from "@novaclaw/llm"
import {
  applyHarnessProvenance,
  applySteerProvenance,
  firstRealUserText,
  HARNESS_NOTICE_PREFIX,
  isHarnessNoticeText,
  isRealUserTurn,
  isSteerText,
  lastRealUserIndex,
  lastRealUserText,
  lastRealUserTurn,
  stripHarnessProvenance,
  stripSteerProvenance,
  STEER_PROVENANCE_PREFIX,
} from "@novaclaw/core/session/steer-provenance"
import { SessionTitle } from "@novaclaw/core/session/title"
import { toolCallsSinceLastUser } from "@novaclaw/core/session/runner/doom-loop"
import { demoteSystemMessages, isRealUserMessage } from "@novaclaw/core/session/runner/context-pack"
import type { SessionMessage } from "@novaclaw/core/session/message"


const user = (text: string): SessionMessage.Message => ({ type: "user", text }) as unknown as SessionMessage.Message
const steer = (text: string): SessionMessage.Message => user(applySteerProvenance(text))
const assistant = (...texts: string[]): SessionMessage.Message =>
  ({ type: "assistant", content: texts.map((text) => ({ type: "text", text })) }) as unknown as SessionMessage.Message
const assistantCall = (name: string, input: Record<string, unknown>, failed: boolean): SessionMessage.Message =>
  ({
    type: "assistant",
    content: [{ type: "tool", name, state: { status: failed ? "error" : "completed", input } }],
  }) as unknown as SessionMessage.Message

const NUDGE = "You have called `bash` with identical arguments 3 times in a row. Stop repeating it."


describe("the steer predicate", () => {
  test("round-trips: apply → detect → strip, and plain user text is never mistaken for a steer", () => {
    const tagged = applySteerProvenance(NUDGE)
    expect(isSteerText(tagged)).toBe(true)
    expect(stripSteerProvenance(tagged)).toBe(NUDGE)
    expect(isSteerText(NUDGE)).toBe(false)
    expect(isSteerText("")).toBe(false)
  })

  test("isRealUserTurn: the user speaking, not a steer riding the user role, not another type", () => {
    expect(isRealUserTurn(user("fix the parser"))).toBe(true)
    expect(isRealUserTurn(steer(NUDGE))).toBe(false)
    expect(isRealUserTurn(assistant("on it"))).toBe(false)
  })
})

describe("the shared transcript walks", () => {
  const context = [user("first task"), assistant("ok"), steer(NUDGE), assistant("retrying"), user("  second task  ")]

  test("lastRealUserTurn locates the newest real turn, trimmed, with its index", () => {
    expect(lastRealUserTurn(context)).toEqual({ index: 4, text: "second task" })
    expect(firstRealUserText(context)).toBe("first task")
    expect(lastRealUserText(context)).toBe("second task")
  })

  test("a steer is skipped, never treated as the boundary of the walk", () => {
    expect(lastRealUserTurn([user("real"), assistant("x"), steer(NUDGE)])).toEqual({ index: 0, text: "real" })
    expect(lastRealUserText([steer(NUDGE)])).toBeUndefined()
    expect(firstRealUserText([steer(NUDGE)])).toBeUndefined()
    expect(lastRealUserIndex([steer(NUDGE)])).toBe(-1)
  })

  test("blank turns carry no text but still mark where the goal started", () => {
    const blanked = [user("old goal"), assistant("x"), user("   ")]
    expect(lastRealUserText(blanked)).toBe("old goal")
    expect(lastRealUserIndex(blanked)).toBe(2)
    expect(lastRealUserIndex([])).toBe(-1)
  })
})


describe("the consumers that already filtered still do, through the shared predicate", () => {
  test("doom-loop: a steer does NOT reset the tool-call window, a real user message does", () => {
    expect(
      toolCallsSinceLastUser([
        user("do the thing"),
        assistantCall("bash", { command: "make" }, true),
        steer(NUDGE),
        assistantCall("bash", { command: "make" }, true),
      ]).length,
    ).toBe(2)
    const afterRealUser = toolCallsSinceLastUser([
      user("old goal"),
      assistantCall("bash", { command: "make" }, true),
      steer(NUDGE),
      user("new goal"),
      assistantCall("read", { path: "x" }, false),
    ])
    expect(afterRealUser.length).toBe(1)
    expect(afterRealUser[0]!.name).toBe("read")
  })

  test("context-pack: the wire-shaped twin agrees with the transcript-shaped predicate", () => {
    expect(isRealUserMessage(Message.user("task"))).toBe(true)
    expect(isRealUserMessage(Message.user(applySteerProvenance(NUDGE)))).toBe(false)
    expect(isRealUserMessage(Message.assistant("hello"))).toBe(false)
    const demoted = demoteSystemMessages([Message.system("a system note")])
    expect(isRealUserMessage(demoted[0]!)).toBe(false)
  })
})

describe("harness notices are not the user speaking", () => {
  const SUBSTITUTION =
    "This turn ran on `provider-a/flash`. Your assigned model `provider-b/big` could not be reached, " +
    "so the harness is retrying it in the background and will return to it when it answers."

  const synthetic = (text: string): SessionMessage.Message =>
    ({ type: "synthetic", text }) as unknown as SessionMessage.Message

  test("round-trips: apply → detect → strip, and plain user text is never mistaken for a notice", () => {
    const tagged = applyHarnessProvenance(SUBSTITUTION)
    expect(isHarnessNoticeText(tagged)).toBe(true)
    expect(stripHarnessProvenance(tagged)).toBe(SUBSTITUTION)
    expect(isHarnessNoticeText(SUBSTITUTION)).toBe(false)
    expect(isHarnessNoticeText("")).toBe(false)
  })

  test("a steer is not marked twice, and a notice is not mistaken for a steer", () => {
    const steered = applySteerProvenance(NUDGE)
    expect(applyHarnessProvenance(steered)).toBe(steered)
    expect(applyHarnessProvenance(applyHarnessProvenance(SUBSTITUTION))).toBe(applyHarnessProvenance(SUBSTITUTION))
    expect(isSteerText(HARNESS_NOTICE_PREFIX + NUDGE)).toBe(false)
  })

  test("the wire twin rejects a marked notice that it would otherwise call a real user turn", () => {
    expect(isRealUserMessage(Message.user(applyHarnessProvenance(SUBSTITUTION)))).toBe(false)
    expect(isRealUserMessage(Message.user("fix the parser"))).toBe(true)
  })

  test("the transcript predicate and the wire twin agree about the same message", () => {
    expect(isRealUserTurn(synthetic(SUBSTITUTION))).toBe(false)
    expect(isRealUserMessage(Message.user(applyHarnessProvenance(SUBSTITUTION)))).toBe(false)
  })
})


const CORE_SRC = path.join(import.meta.dir, "..", "src")
const SESSION_SRC = path.join(CORE_SRC, "session")

const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return walk(full)
    if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) return []
    return [full]
  })

const relative = (root: string, file: string) => path.relative(root, file).split(path.sep).join("/")

const sessionFiles = walk(SESSION_SRC).map((file) => ({ id: relative(SESSION_SRC, file), file }))
const coreFiles = walk(CORE_SRC).map((file) => ({ id: relative(CORE_SRC, file), file }))
const source = (file: string) => fs.readFileSync(file, "utf8")

const USER_ROLE_DISCRIMINATOR = /\b(?:type|role)\s*(?:===|!==)\s*"user"|\bcase\s+"user"\s*:/

const PROVENANCE_VOCABULARY =
  /isSteerText|isRealUserTurn|isRealUserMessage|lastRealUser|firstRealUser|STEER_PROVENANCE_PREFIX|steer-provenance/

const PREFIX_SPEAKERS = new Map<string, string>([
  ["session/steer-provenance.ts", "defines it"],
  ["session/input.ts", "re-exports it for existing callers"],
  [
    "session/runner/strict.ts",
    "PENDING (B2): `lastUserText` still hand-rolls `startsWith` — converge it onto `lastRealUserText`",
  ],
])

const UNFILTERED_USER_ROLE_READS = new Map<string, string>([
  [
    "runner/strict-drain.ts",
    "DELIBERATE: re-finds the id of the message `SessionStrict.lastUserText` already filtered — the provenance question is answered upstream, not here",
  ],
  [
    "interrupt-notice.ts",
    "DELIBERATE: asks whether the newest message is user-ROLE at all (steer included, on purpose), not what the user said",
  ],
])

describe("the ledger scan itself", () => {
  test("guards the guard: the sweep found the modules this unit is about", () => {
    expect(sessionFiles.length).toBeGreaterThan(15)
    const ids = sessionFiles.map((entry) => entry.id)
    for (const expected of [
      "steer-provenance.ts",
      "title.ts",
      "compaction.ts",
      "runner/doom-loop.ts",
      "runner/context-pack.ts",
      "runner/strict.ts",
      "runner/to-llm-message.ts",
    ]) {
      expect(ids).toContain(expected)
    }
  })

  test("the discriminator pattern matches reads and ignores constructions", () => {
    expect(USER_ROLE_DISCRIMINATOR.test('if (message.type === "user") {')).toBe(true)
    expect(USER_ROLE_DISCRIMINATOR.test('if (message.type !== "user") continue')).toBe(true)
    expect(USER_ROLE_DISCRIMINATOR.test('message.role === "user" && ok')).toBe(true)
    expect(USER_ROLE_DISCRIMINATOR.test('    case "user":')).toBe(true)
    expect(USER_ROLE_DISCRIMINATOR.test('Message.make({ role: "user", content })')).toBe(false)
    expect(USER_ROLE_DISCRIMINATOR.test('return { type: "user", text }')).toBe(false)
  })

  test("every ledger row names a file that still exists", () => {
    for (const id of PREFIX_SPEAKERS.keys()) expect(fs.existsSync(path.join(CORE_SRC, id))).toBe(true)
    for (const id of UNFILTERED_USER_ROLE_READS.keys()) expect(fs.existsSync(path.join(SESSION_SRC, id))).toBe(true)
  })
})

describe("the steer predicate is the only form", () => {
  test("no module outside the ledger names STEER_PROVENANCE_PREFIX — helpers only", () => {
    const speakers = coreFiles
      .filter((entry) => /STEER_PROVENANCE_PREFIX/.test(source(entry.file)))
      .map((entry) => entry.id)
      .filter((id) => !PREFIX_SPEAKERS.has(id))
    expect(speakers).toEqual([])
  })

  test("session sources are plain text, so a text-based audit cannot silently skip one", () => {
    const binary = sessionFiles.filter((entry) => fs.readFileSync(entry.file).includes(0)).map((entry) => entry.id)
    expect(binary).toEqual([])
  })
})

describe("every user-role read under session/ answers the provenance question", () => {
  const discriminators = sessionFiles.filter((entry) => USER_ROLE_DISCRIMINATOR.test(source(entry.file)))

  test("a new unfiltered read fails here — route it through session/steer-provenance.ts", () => {
    const unfiltered = discriminators
      .filter((entry) => !PROVENANCE_VOCABULARY.test(source(entry.file)))
      .map((entry) => entry.id)
      .filter((id) => !UNFILTERED_USER_ROLE_READS.has(id))
    expect(unfiltered).toEqual([])
  })

  test("a ledger row that no longer applies fails here — delete it", () => {
    const stale = [...UNFILTERED_USER_ROLE_READS.keys()].filter((id) => {
      const entry = discriminators.find((candidate) => candidate.id === id)
      return entry === undefined || PROVENANCE_VOCABULARY.test(source(entry.file))
    })
    expect(stale).toEqual([])
  })
})