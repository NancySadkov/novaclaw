import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLM, LLMEvent, Message, Model, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { Diary } from "@novaclaw/core/diary"
import { Visceral } from "@novaclaw/core/visceral"
import { VisceralScan } from "@novaclaw/core/visceral/scan"
import { SessionCompaction } from "@novaclaw/core/session/compaction"
import { SessionEvent } from "@novaclaw/core/session/event"
import type { EventV2 } from "@novaclaw/core/event"
import type { SessionMessage } from "@novaclaw/core/session/message"
import type { SessionSchema } from "@novaclaw/core/session/schema"

const DIARY = Visceral.enabled({ ...Visceral.NONE, calc: true, diary: true })
const ARITY = Visceral.arityOf(DIARY)
const NOW = new Date(2026, 11, 8, 0, 5).getTime()

const pages: Diary.Page[] = [
  { day: "2026-12-06", text: "21:00:00 - the plumber comes Thursday at 09:00.", created: 0, updated: 0 },
  { day: "2026-12-07", text: "10:00:00 - Nancy fixed the email tool. 23:50:00 - Nancy is tired and went to bed.", created: 0, updated: 0 },
]

const storeOf = (held: readonly Diary.Page[]): Diary.Store => ({
  page: (_agent, day) => Effect.succeed(held.find((page) => page.day === day)),
  lay: () => Effect.die("not in this test"),
  correct: () => Effect.die("not in this test"),
  search: (_agent, pattern) => Effect.succeed(held.filter((page) => pattern.test(`${page.day} ${page.text}`))),
  list: () => Effect.succeed([...held]),
  earlier: () => Effect.succeed([]),
  count: () => Effect.succeed(held.length),
  replace: () => Effect.succeed({ imported: 0, skipped: 0 }),
  clear: () => Effect.succeed(0),
})

const hostOf = (context: string, recentTokens?: number, held: readonly Diary.Page[] = pages): Visceral.Host => ({
  showEmotion: () => Effect.void,
  react: () => Effect.succeed("reacted"),
  touch: () => Effect.void,
  act: () => Effect.void,
  evaluate: () => Effect.succeed({ value: "" }),
  diary: Diary.book({ store: storeOf(held), agent: "agt_r", caps: Diary.DEFAULT_CAPS, clock: () => NOW, ...(recentTokens === undefined ? {} : { recentTokens }) }),
  held: () => Effect.succeed(Visceral.heldIn(context)),
})

const answer = (host: Visceral.Host, written: string): string => {
  const [call] = VisceralScan.calls(written, ARITY)
  if (call === undefined) throw new Error(`not a visceral: ${written}`)
  return Effect.runSync(Visceral.run(DIARY, call, host)).replace(/^ /, "")
}

const heldPhrase = (text: string): Diary.Source | undefined =>
  (Object.keys(Visceral.HELD_WORDS) as Diary.Source[]).find((source) => Visceral.HELD_WORDS[source].includes(text))

describe("a page splits into entries and back", () => {
  test("stamped entries keep their time, a lead before the first stamp is its own entry, and an unstamped page is one entry", () => {
    expect(Diary.entriesOf({ day: "2026-12-07", text: "10:00:00 - one. 23:50:00 - two." })).toEqual([
      { day: "2026-12-07", stamp: "10:00:00", text: "one." },
      { day: "2026-12-07", stamp: "23:50:00", text: "two." },
    ])
    expect(Diary.entriesOf({ day: "2026-12-07", text: "Before this page was rewritten shorter, it read: 10:00:00 - one." })).toEqual([
      { day: "2026-12-07", text: "Before this page was rewritten shorter, it read:" },
      { day: "2026-12-07", stamp: "10:00:00", text: "one." },
    ])
    expect(Diary.entriesOf({ day: "2026-11-01", text: "an imported page" })).toEqual([{ day: "2026-11-01", text: "an imported page" }])
    expect(Diary.pagesOf(Diary.entriesOf(pages[1]!))).toEqual([{ day: "2026-12-07", text: pages[1]!.text }])
  })
})

describe("recent replaces today: the latest entries across midnight, within a token budget", () => {
  test("just after midnight, recent still brings back last night's entries instead of an empty page", () => {
    expect(answer(hostOf(""), "~recent~")).toBe(
      "Recalled `2026-12-06 21:00:00 - the plumber comes Thursday at 09:00.` `2026-12-07 10:00:00 - Nancy fixed the email tool. 23:50:00 - Nancy is tired and went to bed.`",
    )
  })

  test("a small budget keeps the newest entries and drops the oldest, but always brings back at least one", () => {
    expect(answer(hostOf("", 20), "~recent~")).toBe("Recalled `2026-12-07 23:50:00 - Nancy is tired and went to bed.`")
    expect(Diary.latestOf(pages, 1)).toEqual([{ day: "2026-12-07", text: "23:50:00 - Nancy is tired and went to bed." }])
    expect(Diary.latestOf(pages, 10_000)).toHaveLength(2)
    expect(Diary.latestOf([], 10)).toEqual([])
  })

  test("an empty diary answers Nothing, and the setting is clamped to its range with 4K by default", () => {
    expect(Visceral.NOTHING_WORDS as readonly string[]).toContain(answer(hostOf("", undefined, []), "~recent~"))
    expect(Diary.recentTokensOf({})).toBe(4096)
    expect(Diary.recentTokensOf({ recentDiaryTokens: 1 })).toBe(Diary.RECENT_TOKENS_RANGE[0])
    expect(Diary.recentTokensOf({ recentDiaryTokens: 10_000_000 })).toBe(Diary.RECENT_TOKENS_RANGE[1])
    expect(Diary.recentTokensOf({ recentDiaryTokens: 2.5 })).toBe(4096)
  })

  test("a small model never gets more than a quarter of its context back from recent", () => {
    expect(Diary.recentTokensOf({}, 4096)).toBe(1024)
    expect(Diary.recentTokensOf({ recentDiaryTokens: 8192 }, 262_144)).toBe(8192)
    expect(Diary.recentTokensOf({}, 256)).toBe(Diary.RECENT_TOKENS_RANGE[0])
    expect(Diary.recentTokensOf({}, undefined)).toBe(4096)
  })
})

describe("a lookup brings back only what the context does not already hold", () => {
  const recalledBefore =
    "[Assistant reasoning]: ~recall plumber~ Recalled `2026-12-06 21:00:00 - the plumber comes Thursday at 09:00.` so Thursday."

  test("entries already recalled above are left out, and the rest come back", () => {
    expect(answer(hostOf(recalledBefore), "~recent~")).toBe(
      "Recalled `2026-12-07 10:00:00 - Nancy fixed the email tool. 23:50:00 - Nancy is tired and went to bed.`",
    )
  })

  test("when every entry is already above, the answer says it was recalled rather than Nothing", () => {
    const allRecalled = `${recalledBefore} ~2026-12-07~ Recalled \`2026-12-07 10:00:00 - Nancy fixed the email tool. 23:50:00 - Nancy is tired and went to bed.\``
    expect(heldPhrase(answer(hostOf(allRecalled), "~recent~"))).toBe("recalled")
    expect(heldPhrase(answer(hostOf(recalledBefore), "~recall plumber~"))).toBe("recalled")
    const retired = "[Assistant]: ~remember Nancy is tired and went to bed~ Done."
    expect(answer(hostOf(retired, 20), "~recent~"), "a retired remember in old context holds nothing back").toContain("Recalled")
  })

  test("an earlier version keeps its label whenever any of its lines come back, so old lines never pass as current", () => {
    const label = "Before this page was rewritten shorter, it read:"
    const earlier = { day: "2026-12-05", text: `${label} 08:00:00 - old one. 09:00:00 - old two.` }
    const held = Diary.heldFrom([{ day: "2026-12-04", text: `${label} 07:00:00 - something else.` }, { day: "2026-12-05", text: "08:00:00 - old one." }])
    expect(Diary.freshOf([earlier], held)).toEqual({ kind: "fresh", pages: [{ day: "2026-12-05", text: `${label} 09:00:00 - old two.` }] })
    const all = Diary.heldFrom([earlier])
    expect(Diary.freshOf([earlier], all)).toEqual({ kind: "held", source: "recalled" })
  })

  test("a day nobody wrote on is still Nothing, not already recalled", () => {
    expect(Visceral.NOTHING_WORDS as readonly string[]).toContain(answer(hostOf(recalledBefore), "~2026-12-01~"))
  })

  test("a quote is matched by its entries, whatever the spacing, case or final full stop", () => {
    const loose = "Recalled `2026-12-06 21:00:00 -   THE plumber comes Thursday at 09:00`"
    expect(Visceral.heldIn(loose).recalled.has(Diary.keyOf("the plumber comes Thursday at 09:00."))).toBe(true)
  })

  test("the trainer masks every already-held phrase as the harness's own words, never the model's", () => {
    const pattern = new RegExp(Visceral.outcomePattern(Visceral.DEFAULT_WORDS), "g")
    for (const phrase of Visceral.HELD_WORDS.recalled)
      expect(`~recent~ ${phrase} then`.match(pattern), phrase).toEqual([` ${phrase}`])
  })
})

describe("compaction resolves recalls in the turns it keeps", () => {
  const held = Visceral.HELD_WORDS.recalled[0]!

  test("an already-recalled answer whose lines went into the summary is replaced by the lines themselves", () => {
    const kept = `[Assistant reasoning]: ~recall plumber~ ${held} So Thursday it is.`
    const resolved = Effect.runSync(Visceral.resolveKept(kept, "## Summary\n- the plumber was discussed", hostOf("")))
    expect(resolved).toBe(
      "[Assistant reasoning]: ~recall plumber~ Recalled `2026-12-06 21:00:00 - the plumber comes Thursday at 09:00.` So Thursday it is.",
    )
  })

  test("it stays when its lines are still above it, in the kept turns or in the summary", () => {
    const shown = "[Assistant reasoning]: ~recall plumber~ Recalled `2026-12-06 21:00:00 - the plumber comes Thursday at 09:00.`"
    const kept = `${shown}\n[Assistant reasoning]: ~recall plumber~ ${held} Fine.`
    expect(Effect.runSync(Visceral.resolveKept(kept, "", hostOf("")))).toBe(kept)
    const later = `[Assistant reasoning]: ~recall plumber~ ${held} Fine.`
    expect(Effect.runSync(Visceral.resolveKept(later, shown, hostOf("")))).toBe(later)
  })

  test("only the lines the summary lost come back; text without a held answer is untouched", () => {
    const shown = "Recalled `2026-12-06 21:00:00 - the plumber comes Thursday at 09:00.`"
    const kept = `[Assistant reasoning]: ~recent~ ${held} ok`
    expect(Effect.runSync(Visceral.resolveKept(kept, shown, hostOf("")))).toBe(
      "[Assistant reasoning]: ~recent~ Recalled `2026-12-07 10:00:00 - Nancy fixed the email tool. 23:50:00 - Nancy is tired and went to bed.` ok",
    )
    const plain = "[Assistant]: ~calc 1+1~ Calculated 2. ~recall plumber~ Recalled `x`"
    expect(Effect.runSync(Visceral.resolveKept(plain, "", hostOf("")))).toBe(plain)
  })

  test("the summary answers its lookups first, so the kept turns' held answers stay held and nothing is quoted twice", () => {
    const folded = Effect.runSync(
      Visceral.answerFolded(
        { summary: "## Done\n- checked the diary with ~recent~ and again with ~recent~", recent: `[Assistant reasoning]: ~recent~ ${held} ok` },
        DIARY,
        hostOf(""),
      ),
    )
    expect(folded.summary.match(/2026-12-06 21:00:00/g)).toHaveLength(1)
    expect(heldPhrase(folded.summary.split("~recent~").at(-1)!.trim())).toBe("recalled")
    expect(folded.recent).toBe(`[Assistant reasoning]: ~recent~ ${held} ok`)
  })

  test("lines the kept turns still quote are not recalled again by the summary", () => {
    const recent = "[Assistant reasoning]: ~recent~ Recalled `2026-12-06 21:00:00 - the plumber comes Thursday at 09:00.` `2026-12-07 10:00:00 - Nancy fixed the email tool. 23:50:00 - Nancy is tired and went to bed.`"
    const folded = Effect.runSync(Visceral.answerFolded({ summary: "- looked with ~recent~", recent }, DIARY, hostOf("")))
    expect(heldPhrase(folded.summary.split("~recent~")[1]!.trim())).toBe("recalled")
    expect(folded.recent).toBe(recent)
  })

  test("the compactor hands its final summary and kept turns to the hook, and keeps what it returns", async () => {
    const published: { type: string; data: Record<string, unknown> }[] = []
    const model = Model.make({
      id: "kept-recalls",
      provider: "test",
      route: OpenAIChat.route.with({ limits: { context: 100_000, output: 2_000 } }),
    })
    const compactor = SessionCompaction.make({
      events: {
        publish: (definition: { type: string }, data: Record<string, unknown>) =>
          Effect.sync(() => void published.push({ type: definition.type, data })),
      } as unknown as EventV2.Interface,
      llm: {
        stream: (_request: LLMRequest) =>
          Stream.fromIterable([
            LLMEvent.textDelta({ id: "s", text: "## Goal\n- fix the plumbing" }),
            LLMEvent.stepFinish({ index: 0, reason: "stop", usage: { outputTokens: 8 } }),
          ]),
      },
      prefixHash: () => Effect.succeed("0".repeat(64)),
    })
    const transcript = [
      { type: "user", text: `Plan the week. ${"context ".repeat(400)}` },
      { type: "assistant", content: [{ type: "reasoning", text: `~recall plumber~ ${held} Thursday.` }] },
    ] as unknown as SessionMessage.Message[]
    const seen: { recent: string; summary: string }[] = []
    const compacted = await Effect.runPromise(
      compactor.compactAfterOverflow(
        {
          sessionID: "ses_kept" as unknown as SessionSchema.ID,
          entries: transcript.map((message, index) => ({ seq: index + 1, message })),
          model,
          request: LLM.request({ model, messages: transcript.map((message) => Message.user(JSON.stringify(message))), tools: [] }),
          recalls: (folded) =>
            Effect.sync(() => {
              seen.push(folded)
              return { summary: `${folded.summary} ANSWERED`, recent: folded.recent.replace(held, "RESOLVED") }
            }),
        },
        "auto",
      ),
    )
    expect(compacted).toBe(true)
    expect(seen).toHaveLength(1)
    expect(seen[0]!.recent).toContain(`~recall plumber~ ${held}`)
    expect(seen[0]!.summary).toContain("fix the plumbing")
    const ended = published.find((event) => event.type === SessionEvent.Compaction.Ended.type)!
    expect((ended.data as { recent: string }).recent).toContain("~recall plumber~ RESOLVED")
    expect((ended.data as { text: string }).text).toContain("fix the plumbing ANSWERED")
  })
})
