import { describe, expect, test } from "bun:test"
import { DateTime } from "effect"
import { SessionMessage } from "../message"
import { FELT_PREFIX, isFelt } from "../notice"
import { PromptManager } from "./prompt-manager"
import { FeltTime } from "./felt-time"
import { TodoWriteTool } from "../../tool/todowrite"

const at = (hour: number, minute: number, second: number, date = 15) => new Date(2026, 11, date, hour, minute, second).getTime()
const finished = at(11, 37, 50)
const defaults = FeltTime.settingsOf({})

const ran = (id: string, doneAt = finished, withTool = true) =>
  SessionMessage.Assistant.make({
    id: SessionMessage.ID.make(`msg_${id}`),
    type: "assistant",
    agent: "elara",
    model: { providerID: "spark", id: "elara" } as never,
    content: withTool
      ? [
          SessionMessage.AssistantTool.make({
            type: "tool",
            id: `call_${id}`,
            name: "bash",
            provider: { executed: false },
            state: SessionMessage.ToolStateCompleted.make({
              status: "completed",
              input: { command: "gcc pi.c" },
              content: [{ type: "text", text: "compiled\n" }],
              structured: {},
            }),
            time: { created: DateTime.makeUnsafe(doneAt - 4000), completed: DateTime.makeUnsafe(doneAt) },
          }),
        ]
      : [],
    time: { created: DateTime.makeUnsafe(doneAt - 5000), completed: DateTime.makeUnsafe(doneAt - 4000) },
  } as never)

const user = { type: "user", id: "msg_user", text: "how is it going" } as never
const felt = (text: string) => ({ type: "synthetic", id: `${FELT_PREFIX}1`, text }) as never
const texts = (context: readonly SessionMessage.Message[], now: number, settings = defaults) =>
  FeltTime.sensed(context, now, settings, isFelt).map((sensed) => sensed.text)

describe("felt time", () => {
  test("the clock after a tool is the local time it finished, in HH:MM:SS, with a varied lead", () => {
    const leads = new Set<string>()
    for (let seed = 0; seed < 40; seed++) {
      const said = FeltTime.line(finished, `call_${seed}`)
      expect(said).toMatch(/ 11:37:50\.$/)
      leads.add(said.replace(/ 11:37:50\.$/, ""))
    }
    expect(leads.size).toBeGreaterThan(1)
  })

  test("is felt straight after a tool, once, and not when a message came between", () => {
    const tool = ran("pi")
    expect(texts([tool], finished + 2000)).toEqual([FeltTime.line(finished, "call_pi")])
    expect(texts([tool, felt("It is 11:37:50.")], finished + 2000)).toEqual([])
    expect(texts([tool, user], finished + 60_000)).toEqual([])
    expect(texts([tool], finished + 2000, { ...defaults, afterTools: false })).toEqual([])
    expect(texts([ran("talk", finished, false)], finished + 2000)).toEqual([])
  })

  test("waking after the threshold says how long and what time it is, with the date only on a new day", () => {
    const tool = ran("pi")
    const [woke] = texts([tool, user], finished + 47 * 60_000)
    expect(woke).toMatch(/^(Woke after|Slept for|Back after) 47 minutes\. It is 12:24:50\.$/)
    const [overnight] = texts([tool, user], at(8, 2, 11, 16))
    expect(overnight).toMatch(/ 20 hours 24 minutes\. It is Wednesday 2026-12-16T08:02:11\.$/)
    expect(texts([tool, user], finished + 47 * 60_000, { ...defaults, wakeClock: false })[0]).toMatch(/47 minutes\.$/)
    expect(texts([tool, user], finished + 4 * 60_000)).toEqual([])
    expect(texts([tool, user], finished + 4 * 60_000, { ...defaults, wakeMinutes: 3 })[0]).toMatch(/4 minutes\./)
    expect(texts([tool, user], finished + 47 * 60_000, { ...defaults, wake: false })).toEqual([])
  })

  test("a new day is felt when opted in, even without sleep", () => {
    const tool = ran("late", at(23, 59, 58))
    expect(texts([tool], at(0, 0, 3, 16))).toEqual([FeltTime.line(at(23, 59, 58), "call_late")])
    expect(texts([tool], at(0, 0, 3, 16), { ...defaults, newDay: true })).toEqual([
      "A new day: Wednesday 2026-12-16.",
      FeltTime.line(at(23, 59, 58), "call_late"),
    ])
  })

  test("🔴 a chat begins by feeling the date and time, once, unless waking or its clock is off", () => {
    const now = at(0, 28, 21, 16)
    expect(texts([user], now)).toEqual(["It is Wednesday 2026-12-16T00:28:21."])
    expect(texts([user, felt("It is Wednesday 2026-12-16T00:28:21.")], now)).toEqual([])
    expect(texts([user], now, { ...defaults, wakeClock: false })).toEqual([])
    expect(texts([user], now, { ...defaults, wake: false })).toEqual([])
    expect(texts([], now)).toEqual([])
  })

  test("🔴 a finished compaction is felt like a finished tool: the time it ended, once", () => {
    const ended = at(14, 5, 9)
    const compaction = {
      type: "compaction",
      id: "msg_compacted",
      reason: "auto",
      summary: "work so far",
      recent: "",
      time: { created: DateTime.makeUnsafe(ended - 90_000), completed: DateTime.makeUnsafe(ended) },
    } as never
    expect(texts([ran("pi"), compaction], ended + 1000)).toEqual([FeltTime.line(ended, "msg_compacted")])
    expect(texts([compaction, user], ended + 1000)).toEqual([FeltTime.line(ended, "msg_compacted")])
    expect(texts([compaction, felt("It is 14:05:09.")], ended + 1000)).toEqual([])
    expect(texts([compaction], ended + 1000, { ...defaults, afterTools: false })).toEqual([])
  })

  test("spans read like a person says them", () => {
    expect(FeltTime.span(20_000)).toBe("1 minute")
    expect(FeltTime.span(65 * 60_000)).toBe("1 hour 5 minutes")
    expect(FeltTime.span(2 * 60 * 60_000)).toBe("2 hours")
    expect(FeltTime.span((3 * 24 + 2) * 60 * 60_000)).toBe("3 days 2 hours")
  })

  test("settings default to clock and wake on, five minutes, new day off", () => {
    expect(defaults).toEqual({ afterTools: true, wake: true, wakeMinutes: 5, wakeClock: true, newDay: false })
    expect(FeltTime.settingsOf({ wakeMinutes: 0 }).wakeMinutes).toBe(5)
  })

  test("the senses are described once in an officer's system prompt, never a basic chat's, and hold no clock", () => {
    const base = {
      kind: "agent" as const,
      subordinates: [],
      taskBoard: false,
      os: "Windows",
      kernelRelease: "10",
      arch: "x64",
      shell: "bash",
      owner: "Nancy",
      unattended: false,
    }
    const senses = FeltTime.prompt(defaults)
    expect(PromptManager.generate({ ...base, senses })).toContain(FeltTime.PROMPT_TITLE)
    expect(PromptManager.generate({ ...base, kind: "chat", senses: undefined })).not.toContain(FeltTime.PROMPT_TITLE)
    expect(senses).toContain("Woke after 47 minutes")
    expect(FeltTime.prompt({ ...defaults, wake: false, afterTools: false })).not.toMatch(/Woke|11:37:50/)
    expect(FeltTime.prompt({ ...defaults, newDay: true })).toContain("A new day")
  })

  test("a todo item keeps the time it was first written across rewrites", () => {
    const first = TodoWriteTool.settled([{ content: "Build pi", status: "pending" }], [], finished)
    expect(first[0]!.started).toBe("2026-12-15T11:37:50")
    const later = TodoWriteTool.settled(
      [
        { content: "Build pi", status: "in_progress" },
        { content: "Measure it", status: "pending" },
      ],
      first,
      finished + 90_000,
    )
    expect(later.map((todo) => todo.started)).toEqual(["2026-12-15T11:37:50", "2026-12-15T11:39:20"])
  })
})
