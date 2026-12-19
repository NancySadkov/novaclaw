import { describe, expect, test } from "bun:test"
import { GeneMap } from "../src/genome/gene-map"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Genome, GenomeCheck, GenomeLink, GenomeRecombine } from "@novaclaw/core/genome"
import { VisceralScan } from "../src/visceral/scan"
import { VisceralTools } from "../src/visceral/tools"
import { complete, completeSection } from "./genome-fixture"
import { TrainMemory } from "../src/train/memory"

const exchange = (question: string, answer: string, by?: "model"): string[] => [
  ...(by === undefined ? [] : [`by:${by}`]),
  "system_prompt",
  `mate:${question}`,
  `you:${answer}`,
]

const task = (topic: string): string[] => [
  "system_prompt",
  `mate:Look up ${topic}.`,
  `you:~websearch ${topic}~ Found it.`,
  `mate:Summarize ${topic}.`,
  `you:${topic} in one line.`,
]

const chat = (question: string, answer: string) => ({
  messages: [
    { role: "user", content: question },
    { role: "assistant", content: answer },
  ],
})

const genomeOf = (overrides: Record<string, unknown> = {}): Genome.Document => {
  const read = Genome.documentOf(complete({
    format: Genome.FORMAT,
    name: "Mira",
    variables: [
      { name: "YOU", value: "Mira" },
      { name: "MATE", value: "Nancy" },
      { name: "STORY", value: "no" },
    ],
    sections: [
      {
        id: "identity",
        title: "Who she is",
        kind: "identity",
        germline: true,
        segments: [exchange("Who are you?", "I'm #<YOU>."), exchange("Who am I?", "You're #<MATE>.")],
      },
      { id: "skills", title: "Tools", kind: "skill", segments: [task("rain"), task("trains"), task("tea")] },
      {
        id: "opinions",
        title: "Politics",
        kind: "opinions",
        segments: [exchange("Taxes?", "Simpler is better."), ['when:STORY == "yes"', ...exchange("A story?", "Once upon a time.")]],
      },
    ],
    ...overrides,
  }))
  if (!read.ok) throw new Error(read.error)
  return read.value
}

const linked = async (document: Genome.Document, options: GenomeLink.Options = {}) => {
  const result = await GenomeLink.link(document, { now: Date.UTC(2026, 11, 8), noThink: 0, ...options })
  if (!result.ok) throw new Error(result.error)
  return result
}

const texts = (result: GenomeLink.Linked) => result.examples.map((example) => example.messages.map((message) => message.content).join(" | "))

describe("a genome is read and checked section by section", () => {
  test("every setting is spelled out in the file, and each mistake is named with where it is", () => {
    const document = genomeOf()
    expect(document.sections.map((section) => [section.id, section.on, section.weight, section.splice])).toEqual([
      ["identity", true, 1, "guest"],
      ["skills", true, 1, "host"],
      ["opinions", true, 1, "guest"],
    ])
    expect(document.train).toEqual(Genome.DEFAULT_TRAIN)
    const refusal = (raw: Record<string, unknown>) => {
      const read = Genome.documentOf(raw)
      return read.ok ? { ok: true } : { error: read.error, at: read.at }
    }
    const { train: _train, ...untrained } = complete({ format: Genome.FORMAT, name: "a", sections: [] })
    expect(refusal(untrained)).toEqual({ error: "train is missing: a genome needs every one of format, name, lineage, link, train, sections, with no defaults", at: [] })
    const { epochs: _epochs, ...noEpochs } = Genome.DEFAULT_TRAIN
    expect(refusal(complete({ format: Genome.FORMAT, name: "a", train: noEpochs, sections: [] }))).toEqual({
      error: "train.epochs is missing: train needs every one of epochs, no_think, erase_identity, test_after, unlearn, with no defaults",
      at: ["train"],
    })
    expect(refusal(complete({ format: Genome.FORMAT, name: "a", link: { seed: 1 }, sections: [] }))).toMatchObject({ error: expect.stringContaining("link.splice is missing"), at: ["link"] })
    expect(refusal(complete({ format: Genome.FORMAT, name: "a", lineage: { parents: [] }, sections: [] }))).toMatchObject({
      error: expect.stringContaining("lineage.generation is missing"),
    })
    expect(refusal(complete({ format: Genome.FORMAT, name: "a", train: { ...Genome.DEFAULT_TRAIN, epoch: 3 }, sections: [] }))).toMatchObject({
      error: expect.stringContaining("train.epoch is not a setting here"),
      at: ["train", "epoch"],
    })
    const { weight: _weight, ...unweighted } = completeSection({ id: "a", segments: [] }) as Record<string, unknown>
    expect(refusal({ ...complete({ format: Genome.FORMAT, name: "a", sections: [] }), sections: [unweighted] })).toMatchObject({
      error: "section a: weight is missing: a gene needs every one of title, kind, on, weight, germline, splice, segments, with no defaults",
      at: ["sections", 0],
    })
    for (const old of ["novaclaw.genome/1", "novaclaw.persona/1"])
      expect(refusal(complete({ format: old, name: "a", sections: [] }))).toMatchObject({ error: expect.stringContaining("not a NovaClaw genome") })
    const twice = Genome.documentOf(complete({ format: Genome.FORMAT, sections: [{ id: "a", segments: [] }, { id: "a", segments: [] }] }))
    expect(twice.ok ? "" : twice.error).toContain("two sections are both called a")
    const heavy = Genome.documentOf(complete({ format: Genome.FORMAT, sections: [{ id: "a", weight: 0, segments: [] }] }))
    expect(heavy.ok ? "" : heavy.error).toContain("weight")
    const flat = Genome.documentOf(complete({ format: Genome.FORMAT, conversations: [], sections: [] }))
    expect(flat.ok ? "" : flat.error).toContain("conversations is not a setting here")
    const unknownWriter = Genome.documentOf(complete({ format: Genome.FORMAT, sections: [{ id: "a", segments: [["by:robot", "mate:Hi", "you:Hello"]] }] }))
    expect(unknownWriter.ok ? "" : unknownWriter.error).toContain("by is by:human or by:model")
    const untagged = Genome.documentOf(complete({ format: Genome.FORMAT, sections: [{ id: "a", segments: [["user:Hi", "you:Hello"]] }] }))
    expect(untagged.ok ? "" : untagged.error).toContain("has no known tag")
    const nested = Genome.documentOf(complete({ format: Genome.FORMAT, sections: [{ id: "a", segments: [{ messages: [] }] }] }))
    expect(nested.ok ? "" : nested.error).toContain("is not a list of strings")
  })

  test("a plain list of chats opens as one germline section with every setting spelled out", () => {
    const lines = Genome.parse(`${JSON.stringify(chat("Hi", "Hello"))}\n${JSON.stringify(chat("Bye", "Bye"))}\n`, "Lines")
    expect(lines.ok && lines.convertedFrom).toBe("conversations")
    expect(lines.ok ? lines.document.sections[0]!.segments.length : 0).toBe(2)
    expect(lines.ok ? lines.document.train : undefined).toEqual(Genome.DEFAULT_TRAIN)
  })
})

describe("linking turns the sections that are on into one epoch", () => {
  test("variables are expanded, a failed when drops its chat, and a section switched off trains nothing", async () => {
    const all = await linked(genomeOf())
    expect(texts(all)).toContain("Who are you? | I'm Mira.")
    expect(texts(all).some((line) => line.includes("Once upon a time"))).toBe(false)
    expect(all.sections.map((section) => [section.id, section.conversations, section.linked])).toEqual([
      ["identity", 2, 2],
      ["skills", 3, 3],
      ["opinions", 1, 1],
    ])
    const document = genomeOf()
    const quiet = await linked({ ...document, sections: document.sections.map((section) => (section.id === "opinions" ? { ...section, on: false } : section)) })
    expect(texts(quiet).some((line) => line.includes("Taxes?"))).toBe(false)
    expect(quiet.sections.find((section) => section.id === "opinions")).toMatchObject({ on: false, linked: 0 })
  })

  test("weight repeats a section, a fraction samples it, and a section never drops to nothing", async () => {
    const document = genomeOf()
    const weighted = (weight: number) => ({ ...document, sections: document.sections.map((section) => (section.id === "skills" ? { ...section, weight } : section)) })
    expect((await linked(weighted(2))).sections.find((section) => section.id === "skills")!.linked).toBe(6)
    expect((await linked(weighted(1.5))).sections.find((section) => section.id === "skills")!.linked).toBe(5)
    expect((await linked(weighted(0.1))).sections.find((section) => section.id === "skills")!.linked).toBe(1)
  })

  test("the same seed links the same epoch, so the nightly fingerprint only changes when the genome does", async () => {
    const document = genomeOf()
    const first = await linked(document, { seed: 7 })
    const again = await linked(document, { seed: 7 })
    expect(GenomeLink.fingerprintOf(again)).toBe(GenomeLink.fingerprintOf(first))
    const other = await linked(document, { seed: 8 })
    expect(texts(other).toSorted()).toEqual(texts(first).toSorted())
  })

  test("a chat inherited twice is trained once", async () => {
    const document = genomeOf()
    const doubled = {
      ...document,
      sections: document.sections.map((section) =>
        section.id === "opinions" ? { ...section, segments: [...section.segments, exchange("Who are you?", "I'm #<YOU>.")] } : section,
      ),
    }
    const result = await linked(doubled)
    expect(result.duplicates).toBe(1)
    expect(texts(result).filter((line) => line === "Who are you? | I'm Mira.")).toHaveLength(1)
  })

  test("a model-written majority and a thin germline are both warned about", async () => {
    const document = genomeOf()
    const written = {
      ...document,
      sections: document.sections.map((section) =>
        section.id === "skills" ? { ...section, weight: 10, segments: section.segments.map((segment) => ["by:model", ...segment]) } : section,
      ),
    }
    const result = await linked(written)
    expect(result.byModel).toBe(30)
    expect(result.warnings.map((warning) => warning.text).join(" ")).toContain("written by a model")
    expect(result.warnings.map((warning) => warning.text).join(" ")).toContain("Germline sections are only")
  })
})

describe("splicing puts an identity exchange inside a task, at a turn boundary", () => {
  test("the guest goes between a settled reply and the next request, and the task resumes after it", async () => {
    const result = await linked(genomeOf(), { splice: 1 })
    expect(result.spliced).toBe(3)
    const spliced = result.examples.filter((example) => example.messages.length === 6)
    expect(spliced).toHaveLength(3)
    for (const example of spliced) {
      const roles = example.messages.map((message) => message.role)
      expect(roles).toEqual(["user", "assistant", "user", "assistant", "user", "assistant"])
      expect(example.messages[0]!.content).toStartWith("Look up")
      expect(example.messages[4]!.content).toStartWith("Summarize")
    }
  })

  test("a tool call and its result are never split, and a one-turn task takes the guest as a follow-up", () => {
    const withTool = {
      messages: [
        { role: "user" as const, content: "Search." },
        { role: "assistant" as const, content: "", tool_calls: [{ type: "function" as const, function: { name: "websearch", arguments: {} } }] },
        { role: "tool" as const, content: "result" },
        { role: "assistant" as const, content: "Done." },
        { role: "user" as const, content: "Thanks." },
        { role: "assistant" as const, content: "Any time." },
      ],
    }
    expect(GenomeLink.breaksIn(withTool)).toEqual([4])
    expect(GenomeLink.breaksIn({ messages: [{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello" }] })).toEqual([2])
    expect(GenomeLink.breaksIn({ messages: withTool.messages.slice(0, 4) })).toEqual([4])
    expect(GenomeLink.breaksIn({ messages: withTool.messages.slice(0, 3) })).toEqual([])
  })

  test("a tool written as a visceral is not split from its output either, in a host or in a guest", () => {
    const written = {
      messages: [
        { role: "user" as const, content: "play the cover" },
        { role: "assistant" as const, content: "~shell `ls music`~" },
        { role: "user" as const, content: "~shell~ Output:\n```\ncover.mp3\n```" },
        { role: "assistant" as const, content: "Playing it." },
        { role: "user" as const, content: "Thanks." },
        { role: "assistant" as const, content: "Any time." },
      ],
    }
    expect(GenomeLink.breaksIn(written)).toEqual([4])
    expect(GenomeLink.breaksIn({ messages: written.messages.slice(0, 4) })).toEqual([4])
    expect(GenomeLink.breaksIn({ messages: written.messages.slice(0, 2) })).toEqual([])
    expect(GenomeLink.exchangeOf(written)).toBeUndefined()
    expect(GenomeLink.exchangeOf({ messages: written.messages.slice(4) })).toHaveLength(2)
    expect(GenomeLink.breaksIn({ messages: [written.messages[0]!, written.messages[1]!, { role: "user", content: "~system `two hours passed`~" }, written.messages[3]!] })).toEqual([4])
  })

  test("every answer the harness writes for a tool visceral is recognized as that tool's answer", () => {
    for (const [output, failed] of [["cover.mp3", false], ["", false], ["no such folder", true]] as const)
      expect(VisceralScan.answeredName(VisceralTools.outcomeOf("shell", output, failed, "seed"))).toBe("shell")
    expect(VisceralScan.answeredName("~messenger whatsapp Jason `hi`~")).toBeUndefined()
    expect(VisceralScan.answeredName("~~shell~~ is how I list files")).toBeUndefined()
    expect(GenomeCheck.checked([{ messages: [{ role: "user", content: "list" }, { role: "assistant", content: "~shell `ls`~" }, { role: "user", content: "~shell~ Output:\n```\na\n```" }, { role: "assistant", content: "One file." }] }], 2).toolCalls).toBe(1)
  })
})

describe("recombination makes a child from two parents", () => {
  const partner = (): Genome.Document => {
    const read = Genome.documentOf(complete({
      format: Genome.FORMAT,
      name: "Orin",
      lineage: { generation: 2, parents: [] },
      variables: [{ name: "YOU", value: "Orin" }, { name: "MATE", value: "Nancy" }, { name: "HOME", value: "Tallinn" }],
      sections: [
        { id: "identity", kind: "identity", germline: true, segments: [exchange("Where do you live?", "In #<HOME>.")] },
        { id: "skills", kind: "skill", segments: [task("snow")] },
        { id: "opinions", kind: "opinions", on: false, segments: [exchange("Taxes?", "Higher is fairer."), exchange("Art?", "Always.")] },
        { id: "memories", kind: "memories", segments: [exchange("Last winter?", "We skated.")] },
      ],
    }))
    if (!read.ok) throw new Error(read.error)
    return read.value
  }

  test("germline is kept whole from both, a skill comes whole from one, and lineage records the parents", () => {
    const child = GenomeRecombine.recombine(genomeOf(), partner(), { name: "Lark", seed: 3 })
    const section = (id: string) => child.sections.find((each) => each.id === id)!
    expect(section("identity").segments).toHaveLength(3)
    expect(section("identity").germline).toBe(true)
    expect([1, 3]).toContain(section("skills").segments.length)
    expect(section("memories").segments).toHaveLength(1)
    expect(section("opinions").on).toBe(false)
    expect(child.lineage.generation).toBe(3)
    expect(child.lineage.parents.map((parent) => parent.name)).toEqual(["Mira", "Orin"])
    expect(child.variables?.find((variable) => (variable as { name: string }).name === "YOU")).toMatchObject({ value: "Lark" })
    expect(child.variables?.some((variable) => (variable as { name: string }).name === "HOME")).toBe(true)
    expect(Genome.documentOf(child).ok).toBe(true)
  })

  test("a question both parents answer is one locus: the child inherits one answer, never both", () => {
    const rival = partner()
    const contested = {
      ...rival,
      sections: rival.sections.map((section) =>
        section.id === "identity" ? { ...section, segments: [...section.segments, exchange("Who are  YOU?", "Orin Vale, cartographer.")] } : section,
      ),
    }
    const answers = new Set<string>()
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const child = GenomeRecombine.recombine(genomeOf(), contested, { name: "Lark", seed })
      const identity = child.sections.find((section) => section.id === "identity")!.segments
      const whoAreYou = identity.filter((segment) => GenomeRecombine.locusOf(segment) === "ask:who are you?")
      expect(whoAreYou).toHaveLength(1)
      expect(identity).toHaveLength(3)
      answers.add(JSON.stringify(whoAreYou[0]))
    }
    expect(answers.size).toBe(2)
  })

  test("the same parents and seed give the same child, and the child links", async () => {
    const one = GenomeRecombine.recombine(genomeOf(), partner(), { name: "Lark", seed: 3 })
    const two = GenomeRecombine.recombine(genomeOf(), partner(), { name: "Lark", seed: 3 })
    expect(JSON.stringify(two)).toBe(JSON.stringify(one))
    const result = await linked(one)
    expect(texts(result)).toContain("Who are you? | I'm Lark.")
    expect(texts(result)).toContain("Where do you live? | In Tallinn.")
  })
})

test("linkFile reports where in the file a broken genome is", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "genome-"))
  const file = path.join(folder, "broken.genome.json")
  writeFileSync(file, JSON.stringify(complete({ format: Genome.FORMAT, sections: [{ id: "a", segments: [["mate:#<NOPE>", "you:x"]] }] }), null, 2))
  const result = await GenomeLink.linkFile(file)
  expect(result.ok).toBe(false)
  expect(result.ok ? "" : result.error).toContain("NOPE")
})

describe("the gene map: which genes each line of the epoch was linked from", () => {
  test("every epoch line names its gene, a spliced line names both, and a copy without thinking is marked", async () => {
    const result = await linked(genomeOf(), { splice: 1, noThink: 50 })
    expect(result.origins).toHaveLength(result.examples.length)
    const known = new Set(["identity", "skills", "opinions"])
    for (const origin of result.origins) for (const gene of origin.genes) expect(known.has(gene)).toBe(true)
    const spliced = result.examples.flatMap((example, index) => (example.messages.length === 6 ? [result.origins[index]!] : []))
    expect(spliced.length).toBeGreaterThan(0)
    for (const origin of spliced) {
      expect(origin.genes[0]).toBe("skills")
      expect(origin.genes).toHaveLength(2)
      expect(["identity", "opinions"]).toContain(origin.genes[1]!)
    }
    expect(result.origins.filter((origin) => origin.noThink === true)).toHaveLength(result.withoutThinking)
    for (const [index, origin] of result.origins.entries())
      if (origin.noThink === true)
        expect(result.examples[index]!.messages.every((message) => message.role !== "assistant" || message.reasoning_content === undefined)).toBe(true)
  })

  test("a warning names the gene file and conversation it found, so the user can go fix that one", async () => {
    const document = genomeOf()
    const skills = document.sections.find((section) => section.id === "skills")!
    const long = exchange("Tell the whole saga", "Once ".repeat(20_000))
    const withLong = {
      ...document,
      sections: document.sections.map((section) => (section.id === "skills" ? { ...section, segments: [...section.segments, long] } : section)),
    }
    const result = await linked(withLong)
    expect(result.origins.every((origin) => origin.at.length > 0)).toBe(true)
    const check = GenomeCheck.checked(result.examples, 2, TrainMemory.budgetOf({ GPU_GB: "24", MAX_TOKENS: "8192" }), result.origins)
    const memory = check.warnings.find((warning) => warning.text.includes("longer than about"))!
    expect(memory.places).toHaveLength(1)
    expect(memory.places![0]).toStartWith(`skills.json conversation ${skills.segments.length + 1}: "Tell the whole saga" (about `)
    const fits = GenomeCheck.checked(result.examples, 2, TrainMemory.budgetOf({ GPU_GB: "56", MAX_TOKENS: "200000" }), result.origins)
    expect(fits.warnings.some((warning) => warning.text.includes("longer than about"))).toBe(false)
  })

  test("the map lists only the genes that are switched on, whatever set that is", async () => {
    const document = genomeOf()
    const off = { ...document, sections: document.sections.map((section) => (section.id === "opinions" ? { ...section, on: false } : section)) }
    const result = await linked(off)
    const map = GeneMap.of({ genome: result.name, epoch: "tr_1.jsonl", sections: result.sections, origins: result.origins })
    expect(map.format).toBe("novaclaw.genemap/1")
    expect(map.genes.map((gene) => [gene.name, gene.examples])).toEqual([
      ["identity", 2],
      ["skills", 3],
    ])
    expect(map.examples).toHaveLength(result.examples.length)
    expect(map.examples.some((example) => example.genes.includes("opinions"))).toBe(false)
    expect(GeneMap.fileFor("C:/data/train/mira/tr_1.jsonl")).toBe("C:/data/train/mira/tr_1.genemap.json")
  })
})
