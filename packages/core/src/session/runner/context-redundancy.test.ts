import { describe, expect, test } from "bun:test"
import { Message } from "@novaclaw/llm"
import { pack } from "./context-pack"
import {
  MAX_GROUP_MEMBERS,
  MAX_UNIQUE_SHINGLES_LOST,
  SHINGLE_SIZE,
  coverage,
  findRedundant,
  jaccard,
  lexicalWords,
  redundancyVerdict,
  shingleProfile,
  shingles,
} from "./context-redundancy"

const prose = (seed: number, words = 600): string => {
  let state = (seed * 2654435761) >>> 0
  const out: string[] = []
  for (let i = 0; i < words; i++) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    out.push("w" + (state % 5000))
  }
  return out.join(" ")
}

const edit = (text: string, edits: number): string => {
  const words = text.split(" ")
  const stride = Math.max(1, Math.floor(words.length / (edits + 1)))
  for (let i = 0; i < edits; i++) words[(i + 1) * stride] = "changed" + i
  return words.join(" ")
}

const user = (text: string) => Message.user(text)
const assistantText = (text: string) => Message.assistant(text)
const think = (text: string) => ({ type: "reasoning" as const, text })
const call = (id: string, name: string, input: unknown) =>
  Message.assistant([think("let me look"), { type: "tool-call" as const, id, name, input }])
const result = (id: string, name: string, body: string) => Message.tool({ id, name, result: body, resultType: "text" })

describe("lexicalWords", () => {
  test("lowercases and treats punctuation as a separator", () => {
    expect(lexicalWords("Foo.Bar/baz_qux")).toEqual(["foo", "bar", "baz_qux"])
  })

  test("minified JSON shingles as words, not one giant token", () => {
    expect(lexicalWords('{"path":"src/a.ts","n":12}')).toEqual(["path", "src", "a", "ts", "n", "12"])
  })

  test("non-Latin prose keeps its words", () => {
    expect(lexicalWords("Привет, мир")).toEqual(["привет", "мир"])
  })
})

describe("shingleProfile", () => {
  test("positions = words - SHINGLE_SIZE + 1 for distinct text", () => {
    const profile = shingleProfile(prose(1, 100))
    expect(profile.positions).toBe(100 - SHINGLE_SIZE + 1)
    expect(profile.set.size).toBe(profile.positions)
  })

  test("a text shorter than one shingle degenerates to exactly one shingle", () => {
    const profile = shingleProfile("a b c")
    expect(profile.positions).toBe(1)
    expect(profile.set.size).toBe(1)
  })

  test("repetition shows up as density, not cardinality", () => {
    const profile = shingleProfile("the same log line here ".repeat(60))
    expect(profile.set.size).toBeLessThan(profile.positions * 0.25)
  })

  test("empty text yields no shingles", () => {
    expect(shingleProfile("   ").set.size).toBe(0)
  })
})

describe("jaccard / coverage", () => {
  const a = shingles(prose(2))
  const b = shingles(prose(3))

  test("identical sets score 1, disjoint sets score 0", () => {
    expect(jaccard(a, a)).toBe(1)
    expect(jaccard(a, b)).toBeLessThan(0.05)
    expect(coverage(a, a)).toBe(1)
  })

  test("coverage is asymmetric — a subset is covered, its superset is not", () => {
    const whole = shingles(prose(4, 600))
    const half = shingles(prose(4, 600).split(" ").slice(0, 300).join(" "))
    expect(coverage(half, whole)).toBe(1)
    expect(coverage(whole, half)).toBeLessThan(0.55)
  })

  test("an empty side scores 0 rather than dividing by zero", () => {
    expect(jaccard(new Set(), a)).toBe(0)
    expect(coverage(new Set(), a)).toBe(0)
  })
})

describe("redundancyVerdict", () => {
  test("a byte-identical re-read is redundant", () => {
    const body = prose(5)
    expect(redundancyVerdict(shingles(body), shingles(body)).redundant).toBe(true)
  })

  test("a one-line edit is still redundant (near-duplicate route)", () => {
    const body = prose(6)
    const verdict = redundancyVerdict(shingles(edit(body, 1)), shingles(body))
    expect(verdict.jaccard).toBeGreaterThan(0.8)
    expect(verdict.redundant).toBe(true)
  })

  test("unrelated text of the same shape is NOT redundant", () => {
    expect(redundancyVerdict(shingles(prose(7)), shingles(prose(8))).redundant).toBe(false)
  })

  const versioned = redundancyVerdict(shingles(edit(prose(9), 6)), shingles(prose(9)))

  test("the unique-content veto refuses a version that differs by real content", () => {
    expect(versioned.uniqueLost).toBeGreaterThan(MAX_UNIQUE_SHINGLES_LOST)
    expect(versioned.redundant).toBe(false)
  })

  test("NEGATIVE CONTROL: without the veto that same pair would have been declared redundant", () => {
    expect(versioned.jaccard >= 0.8 || versioned.coverage >= 0.9).toBe(true)
    expect(versioned.redundant).toBe(false)
  })

  test("a newer SUBSET never justifies discarding the fuller older text", () => {
    const whole = shingles(prose(10, 600))
    const half = shingles(prose(10, 600).split(" ").slice(0, 300).join(" "))
    expect(redundancyVerdict(half, whole).redundant).toBe(true)
    expect(redundancyVerdict(whole, half).redundant).toBe(false)
  })
})

describe("findRedundant", () => {
  const body = prose(11)
  const item = (key: string, text: string) => ({ key, text })

  test("same key, same content: the older is marked, the newest survives", () => {
    const found = findRedundant([item("k", body), item("k", body), item("k", body)])
    expect(found.map((r) => r.index)).toEqual([0, 1])
    expect(found.every((r) => r.retainedIndex === 2)).toBe(true)
  })

  test("THE IDENTITY GATE: identical text under DIFFERENT keys is never compared", () => {
    expect(findRedundant([item("read a.ts", body), item("read b.ts", body)])).toEqual([])
  })

  test("ineligible slots (undefined) are neither candidates nor covers", () => {
    expect(findRedundant([item("k", body), undefined, item("k", body)]).map((r) => r.index)).toEqual([0])
    expect(findRedundant([item("k", body), undefined])).toEqual([])
  })

  test("a low-density text is refused however identical it is", () => {
    const repeated = "the same log line here ".repeat(200)
    expect(findRedundant([item("k", repeated), item("k", repeated)])).toEqual([])
  })

  test("a text with too few distinct shingles is refused", () => {
    const tiny = "alpha beta gamma delta epsilon zeta eta theta"
    expect(findRedundant([item("k", tiny), item("k", tiny)])).toEqual([])
  })

  test("work is BOUNDED — only the newest MAX_GROUP_MEMBERS of a group are considered", () => {
    const members = 20
    const found = findRedundant(Array.from({ length: members }, () => item("k", body)))
    expect(found).toHaveLength(MAX_GROUP_MEMBERS - 1)
    expect(found[0]!.index).toBe(members - MAX_GROUP_MEMBERS)
  })

  test("idempotent: nothing new is found on its own output", () => {
    const items = [item("k", body), item("k", body), item("k", body)]
    const found = findRedundant(items)
    const survivors = items.filter((_, i) => !found.some((r) => r.index === i))
    expect(findRedundant(survivors)).toEqual([])
  })

  test("deterministic: two runs agree exactly", () => {
    const items = [item("k", body), item("j", prose(12)), item("k", edit(body, 1)), item("j", prose(12))]
    expect(findRedundant(items)).toEqual(findRedundant(items))
  })
})



describe("legible context findings (A2.1 ③)", () => {
  test("names one dominant tool result with the number behind it", () => {
    const body = prose(55, 2_400)
    const messages = [
      user("inspect it"),
      call("large", "read", { path: "src/large.ts" }),
      result("large", "read", body),
      assistantText("done"),
    ]
    const finding = pack(messages, 100_000).findings.find((item) => item.kind === "dominant-tool-output")
    expect(finding).toEqual({
      kind: "dominant-tool-output",
      tool: "read",
      target: "src/large.ts",
      tokens: expect.any(Number),
      percent: expect.any(Number),
    })
    if (finding?.kind === "dominant-tool-output") {
      expect(finding.tokens).toBeGreaterThanOrEqual(512)
      expect(finding.percent).toBeGreaterThanOrEqual(50)
    }
  })

  test("never serializes arbitrary call input into a diagnostic target", () => {
    const body = prose(56, 2_400)
    const messages = [
      user("check it"),
      call("secret", "request", { apiKey: "must-not-appear", prompt: "private content" }),
      result("secret", "request", body),
    ]
    const encoded = JSON.stringify(pack(messages, 100_000).findings)
    expect(encoded).not.toContain("must-not-appear")
    expect(encoded).not.toContain("private content")
  })

  test("strips credentials and query secrets from a URL target", () => {
    const body = prose(56, 2_400)
    const url = "https://alice:password@example.test/private/report?token=DO-NOT-LEAK#secret"
    const messages = [
      user("inspect"),
      call("1", "webfetch", { url }),
      result("1", "webfetch", body),
      assistantText("done"),
    ]
    const findings = pack(messages, 100_000).findings
    expect(findings).toContainEqual({
      kind: "dominant-tool-output",
      tool: "webfetch",
      target: "https://example.test/private/report",
      tokens: expect.any(Number),
      percent: expect.any(Number),
    })
    const encoded = JSON.stringify(findings)
    expect(encoded).not.toContain("alice")
    expect(encoded).not.toContain("password")
    expect(encoded).not.toContain("DO-NOT-LEAK")
    expect(encoded).not.toContain("#secret")
  })

  test("same payload from different file calls produces no duplicate finding", () => {
    const body = prose(57)
    const messages = [
      user("compare"),
      call("a", "read", { path: "src/a.ts" }),
      result("a", "read", body),
      call("b", "read", { path: "src/b.ts" }),
      result("b", "read", body),
    ]
    expect(pack(messages, 100_000).findings.some((item) => item.kind === "duplicate-tool-output")).toBe(false)
  })

  test("findings are deterministic structured facts, never an opaque health score", () => {
    const messages = [
      user("read it"),
      call("a", "read", { path: "src/a.ts" }),
      result("a", "read", prose(58)),
      call("b", "read", { path: "src/a.ts" }),
      result("b", "read", prose(58)),
    ]
    expect(pack(messages, 100_000).findings).toEqual(pack(messages, 100_000).findings)
    expect(JSON.stringify(pack(messages, 100_000).findings)).not.toMatch(/score|health/i)
  })

  test("a repeated output is reported, never rewritten: the packed history stays byte-identical", () => {
    const body = prose(59)
    const messages = [
      user("read it twice"),
      call("a", "read", { path: "src/a.ts" }),
      result("a", "read", body),
      call("b", "read", { path: "src/a.ts" }),
      result("b", "read", body),
      assistantText("same file"),
    ]
    const packed = pack(messages, 100)
    expect(packed.messages).toEqual(messages)
    expect(packed.repaired).toBe(0)
    expect(packed.fits).toBe(false)
    expect(packed.findings).toContainEqual({
      kind: "duplicate-tool-output",
      tool: "read",
      target: "src/a.ts",
      occurrences: 2,
      repeatedTokens: expect.any(Number),
    })
  })
})
