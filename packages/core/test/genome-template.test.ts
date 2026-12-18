import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Ncm } from "../src/ncm"
import { Genome, GenomeFiles, GenomeLink, GenomeSegment, GenomeTemplate } from "../src/genome"
import { complete } from "./genome-fixture"

const NAMES = GenomeTemplate.nameVariables("Elara", "Nancy")

const persona = ({ conversations, ...extra }: Record<string, unknown>) => complete({
  format: Genome.FORMAT,
  name: "share",
  system_prompt: "You are #<YOU>. #<MATE> owns you.",
  variables: [
    ...NAMES,
    { name: "PET", value: "cat" },
    { name: "GREETING", value: "Hello #<MATE>, the #<PET> is fed" },
  ],
  sections: [
    {
      id: "talk",
      kind: "identity",
      segments: ((conversations as Talk[] | undefined) ?? [
        {
          note: "kept #<YOU> literal? no, notes expand too",
          messages: [
            { role: "user", content: "Who are you?" },
            { role: "assistant", content: "#<YOU>. #<GREETING>.", reasoning_content: "#<MATE> asks again." },
          ],
        },
      ]).map(segmentOf),
    },
  ],
  ...extra,
})

interface Talk {
  readonly when?: string
  readonly literal?: boolean
  readonly note?: string
  readonly messages: { readonly role: string; readonly content: string; readonly reasoning_content?: string }[]
}

const segmentOf = (talk: Talk): GenomeSegment.Segment =>
  GenomeSegment.segmentOf(talk.messages as never, {
    sharedSystem: true,
    ...(talk.note === undefined ? {} : { note: talk.note }),
    ...(talk.when === undefined ? {} : { when: talk.when }),
    ...(talk.literal === true ? { literal: true } : {}),
  })

const talkOf = (document: unknown): Talk[] =>
  (document as { sections: { segments: GenomeSegment.Segment[] }[] }).sections[0]!.segments.map((segment) => {
    const read = GenomeSegment.exampleOf(segment, undefined, undefined)
    if (!read.ok) throw new Error(read.error)
    const when = GenomeSegment.valueOf(segment, "when")
    return { ...(when === undefined ? {} : { when }), messages: read.value.messages as Talk["messages"] }
  })

describe("GenomeTemplate", () => {
  test("names are ordinary variables, and a later variable may use them", async () => {
    const result = await GenomeTemplate.expand(persona({}))
    if (!result.ok) throw new Error(result.error)
    const document = result.document as ReturnType<typeof persona>
    expect(document.system_prompt).toBe("You are Elara. Nancy owns you.")
    expect(talkOf(document).at(0)!.messages[1]).toEqual({
      role: "assistant",
      content: "Elara. Hello Nancy, the cat is fed.",
      reasoning_content: "Nancy asks again.",
    })
    expect(document.variables).toEqual(persona({}).variables)
  })

  test("one ISO date variable gives every form of that date, and expressions compute with it", async () => {
    const result = await GenomeTemplate.expand(
      persona({
        variables: [...NAMES, { name: "BIRTHDAY", value: "1985-11-30", about: "your birthday, before 4 December" }, { name: "PLACE", value: "Moscow" }],
        conversations: [
          {
            messages: [
              { role: "user", content: "when?" },
              {
                role: "assistant",
                content:
                  "#<BIRTHDAY_DAY_TH> of #<BIRTHDAY_MONTH_NAME> #<BIRTHDAY_YEAR>, #<BIRTHDAY_DAY> #<BIRTHDAY_MON> #<BIRTHDAY>; new Date(2027,#[BIRTHDAY_MONTH-1],#<BIRTHDAY_DAY>); #[27 + BIRTHDAY_DAY_OF_YEAR] days; #[2027 - BIRTHDAY_YEAR]; #<YOU_LOWER>-todo.md; 2027-#<BIRTHDAY_MONTH_DAY>; #<PLACE_LENGTH>",
              },
            ],
          },
        ],
      }),
    )
    if (!result.ok) throw new Error(result.error)
    expect(talkOf(result.document)[0]!.messages[1]!.content).toBe(
      "30th of November 1985, 30 nov 1985-11-30; new Date(2027,10,30); 361 days; 42; elara-todo.md; 2027-11-30; 6",
    )
    expect(GenomeTemplate.variablesOf([{ name: "BIRTHDAY", value: "1985-11-30", about: " before 4 December " }])).toEqual({
      ok: true,
      variables: [{ name: "BIRTHDAY", value: "1985-11-30", about: "before 4 December" }],
    })
  })

  test("one pronoun gives every form, verb agreement included, and a noun can follow it", async () => {
    const sentence =
      "#<PRONOUN_CAP> know#<PRONOUN_S> it and #<PRONOUN> #<PRONOUN_IS> here; ask #<PRONOUN_OBJECT> about #<PRONOUN_POSSESSIVE> plans, the tree is #<PRONOUN_OWN>, #<PRONOUN> did it #<PRONOUN_SELF>. #<PRONOUN_POSSESSIVE_CAP> #<KID>."
    const said = async (pronoun: string) => {
      const result = await GenomeTemplate.expand(
        persona({
          variables: [
            ...NAMES,
            { name: "PRONOUN", value: pronoun },
            { name: "KID", value: "#if PRONOUN_HE\nboy\n#elif PRONOUN_THEY\nkid\n#else\ngirl\n#endif" },
          ],
          conversations: [{ messages: [{ role: "user", content: "x" }, { role: "assistant", content: sentence }] }],
        }),
      )
      if (!result.ok) throw new Error(result.error)
      return talkOf(result.document)[0]!.messages[1]!.content
    }
    expect(await said("she")).toBe("She knows it and she is here; ask her about her plans, the tree is hers, she did it herself. Her girl.")
    expect(await said("he")).toBe("He knows it and he is here; ask him about his plans, the tree is his, he did it himself. His boy.")
    expect(await said("they")).toBe(
      "They know it and they are here; ask them about their plans, the tree is theirs, they did it themself. Their kid.",
    )
  })

  test("a conversation's when keeps it only while its condition holds, and the key never reaches training", async () => {
    const conversation = (when: string, text: string) => ({
      when,
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: text },
      ],
    })
    const expanded = async (pets: string) => {
      const result = await GenomeTemplate.expand(
        persona({
          variables: [...NAMES, { name: "PET", value: pets }, { name: "GREETING", value: "Hello" }],
          conversations: [conversation("PET", "about #<PET>"), conversation("!PET", "no pet"), { messages: talkOf(persona({}))[0]!.messages }],
        }),
      )
      if (!result.ok) throw new Error(result.error)
      return talkOf(result.document)
    }
    const withPet = await expanded("cat")
    expect(withPet.map((item) => item.messages[1]!.content)).toEqual(["about cat", "Elara. Hello."])
    expect(withPet.some((item) => "when" in item)).toBe(false)
    expect((await expanded("")).map((item) => item.messages[1]!.content)).toEqual(["no pet", "Elara. Hello."])
  })

  test("a genome that uses a name it never defines is refused by that name, with no hidden fallback", async () => {
    const result = await GenomeTemplate.expand(persona({ variables: [{ name: "PET", value: "cat" }] }))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain("no variable is called YOU")
    expect(result.error).toContain("no variable is called MATE")
  })

  test("a nameless system prompt with viscerals speaks of the MATE variable's person", async () => {
    const read = Genome.documentOf(persona({ system_prompt: undefined, viscerals: { builtin: { touch: true } } }))
    if (!read.ok) throw new Error(read.error)
    const linked = await GenomeLink.link(read.value, { noThink: 0 })
    if (!linked.ok) throw new Error(linked.error)
    expect(linked.examples[0]!.system).toContain("Nancy")
  })

  test("text that names no variable is left exactly as written, code included", async () => {
    const code = "#include <stdio.h>\n#define X 1\nint main(){return X;}"
    const result = await GenomeTemplate.expand(
      persona({
        conversations: [
          {
            messages: [
              { role: "user", content: code },
              { role: "assistant", content: "ok" },
            ],
          },
        ],
      }),
    )
    if (!result.ok) throw new Error(result.error)
    expect(
      talkOf(result.document)[0]!.messages[0]!.content,
    ).toBe(code)
  })

  test("templated text keeps lines that look like definitions, and #if chooses by variable", async () => {
    const text = "#<YOU> wrote:\n#include <stdio.h>\n#define X 1\n#if PET\nmeow\n#else\nwoof\n#endif\n#if NOTHING\nnever\n#endif"
    const variables = [...(persona({}).variables as unknown[]), { name: "NOTHING", value: "" }]
    const result = await GenomeTemplate.expand(persona({ system_prompt: text, variables }))
    if (!result.ok) throw new Error(result.error)
    expect((result.document as { system_prompt: string }).system_prompt).toBe(
      "Elara wrote:\n#include <stdio.h>\n#define X 1\nmeow\n",
    )
  })

  test("refuses bad variable lists by name", () => {
    expect(GenomeTemplate.variablesOf([{ name: "pet", value: "x" }])).toEqual({
      ok: false,
      error: "variable 1: a name is UPPER_SNAKE_CASE, like PET_NAME",
    })
    expect(GenomeTemplate.variablesOf([{ name: "MATE", value: "x" }])).toEqual({ ok: true, variables: [{ name: "MATE", value: "x" }] })
    expect(
      GenomeTemplate.variablesOf([
        { name: "A", value: "1" },
        { name: "A", value: "2" },
      ]),
    ).toEqual({ ok: false, error: "variable A is defined twice" })
    expect(GenomeTemplate.variablesOf([{ name: "A", value: 3 }])).toEqual({
      ok: false,
      error: "variable A: its value is text",
    })
    expect(GenomeTemplate.variablesOf(undefined)).toEqual({ ok: true, variables: [] })
  })

  test("a one-line JSONL file and a plain list open as a genome whose chats train exactly as written", async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "genome-template-"))
    try {
      const line = path.join(folder, "one.jsonl")
      const code = "#<MATE>?\n#if DEBUG\nlog()\n#endif"
      writeFileSync(line, `${JSON.stringify({ messages: [{ role: "user", content: code }, { role: "assistant", content: "hi" }] })}\n`)
      const read = await GenomeLink.linkFile(line, { noThink: 0 })
      if (!read.ok) throw new Error(read.error)
      expect(read.examples[0]!.messages[0]!.content).toBe(code)
      const opened = GenomeFiles.open(line)
      expect(opened.ok && GenomeSegment.hasFlag(opened.document.sections[0]!.segments[0]!, "literal")).toBe(true)
      const list = path.join(folder, "list.json")
      writeFileSync(list, JSON.stringify([{ messages: [{ role: "user", content: "q" }, { role: "assistant", content: "a" }] }]))
      const plain = GenomeFiles.open(list)
      expect(plain.ok && plain.convertedFrom).toBe("conversations")
      expect(plain.ok && GenomeSegment.hasFlag(plain.document.sections[0]!.segments[0]!, "literal")).toBe(false)
      expect((await GenomeLink.linkFile(list)).ok).toBe(true)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  test("a broken template fails with where it is", async () => {
    const unexpected = await GenomeTemplate.expand(persona({ system_prompt: "#<YOU>\n#else\n" }))
    expect(unexpected.ok ? "" : unexpected.error).toBe(
      "the genome has 1 problem to fix before it can train. Fix each in the file, then train again:\n- system_prompt, line 2 of that text: Unexpected `#else`",
    )
    const command = await GenomeTemplate.expand(
      persona({
        conversations: [
          {
            messages: [
              { role: "user", content: "#<MATE> #(ls)" },
              { role: "assistant", content: "ok" },
            ],
          },
        ],
      }),
    )
    expect(command.ok ? "" : command.error).toBe(
      "the genome has 1 problem to fix before it can train. Fix each in the file, then train again:\n- section talk, segment 1, element 2 (mate:): command failed: a genome runs no commands; write ##( for a literal #(",
    )
  })

  test("every name that matches nothing fails, each with its line in the file, its conversation and a way to fix it", async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "genome-template-"))
    try {
      const file = path.join(folder, "share.genome.json")
      const document = persona({
        variables: [
          ...NAMES,
          { name: "GREETING", value: "Hi #<PET>" },
          { name: "PET", value: "cat" },
          { name: "PRONOUN", value: "xe" },
          { name: "BIRTHDAY", value: "soon" },
        ],
        conversations: [
          { messages: [{ role: "user", content: "hello" }, { role: "assistant", content: "ok" }] },
          {
            when: "PETS",
            messages: [
              { role: "user", content: "about #<PET>" },
              { role: "assistant", content: "first\nask #<PRONOUN_OBJECT_CAP>", reasoning_content: "#if PRONOUN_HE\nhe\n#endif\n#<BIRTHDAY_YEAR>" },
            ],
          },
          { messages: [{ role: "user", content: "#<USERNAM> and ##<KEPT>" }, { role: "assistant", content: "#<DONE_WORD>" }] },
        ],
      })
      writeFileSync(file, JSON.stringify(document, null, 2))
      const read = await GenomeLink.linkFile(file)
      expect(read.ok ? "" : read.error).toBe(
        [
          `${file}: the genome has 6 problems to fix before it can train. Fix each in the file, then train again:`,
          "- line 18 of the file, variable GREETING: PET is used before it is defined; move variable PET above the variable that uses it",
          "- line 44 of the file, section talk, segment 2, element 1 (when:): no variable is called PETS; check the spelling, add PETS to variables, or write ##< for a literal #<",
          '- line 47 of the file, section talk, segment 2, element 4 (reason:), line 1 of that text: PRONOUN_HE exists only when PRONOUN is she, he or they, and PRONOUN is "xe"; set PRONOUN to one of them, or write the words out',
          '- line 47 of the file, section talk, segment 2, element 4 (reason:), line 4 of that text: BIRTHDAY_YEAR exists only when BIRTHDAY is a date like 1985-11-30, and BIRTHDAY is "soon"',
          '- line 48 of the file, section talk, segment 2, element 5 (you:), line 2 of that text: PRONOUN_OBJECT_CAP exists only when PRONOUN is she, he or they, and PRONOUN is "xe"; set PRONOUN to one of them, or write the words out',
          "- line 52 of the file, section talk, segment 3, element 2 (mate:): no variable is called USERNAM; check the spelling, add USERNAM to variables, or write ##< for a literal #<",
        ].join("\n"),
      )
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  test("DATE is the training day, and every BIRTHDAY gives an AGE on it", async () => {
    const trainingDay = new Date(2026, 11, 7, 3, 0).getTime()
    const document = persona({
      variables: [
        ...NAMES,
        { name: "USER_BIRTHDAY", value: "1985-11-30" },
        { name: "LEGEND_BIRTHDAY", value: "#<USER_BIRTHDAY>" },
        { name: "AGENT_BIRTHDAY", value: "2000-12-25" },
        { name: "BIRTHDAY", value: "2026-12-07" },
      ],
      conversations: [
        {
          messages: [
            { role: "user", content: "How old are we?" },
            {
              role: "assistant",
              content: "#<USER_AGE> #<LEGEND_AGE> #<AGENT_AGE> #<AGE> #[DATE_YEAR - USER_BIRTHDAY_YEAR]",
              reasoning_content: "Today is #<DATE>, the #<DATE_DAY_TH> of #<DATE_MONTH_NAME>.",
            },
          ],
        },
      ],
    })
    const result = await GenomeTemplate.expand(document, undefined, trainingDay)
    if (!result.ok) throw new Error(result.error)
    const answer = talkOf(result.document)[0]!.messages[1]!
    expect(answer.content).toBe("41 41 25 0 41")
    expect(answer.reasoning_content).toBe("Today is 2026-12-07, the 7th of December.")
    const nextYear = await GenomeTemplate.expand(document, undefined, new Date(2027, 11, 26).getTime())
    if (!nextYear.ok) throw new Error(nextYear.error)
    expect(talkOf(nextYear.document)[0]!.messages[1]!.content).toBe("42 42 27 1 42")
  })

  test("a DATE or AGE the genome writes itself wins, and an age without a birthday says what is missing", async () => {
    const own = await GenomeTemplate.expand(
      persona({
        variables: [...NAMES, { name: "DATE", value: "1999-01-02" }, { name: "BIRTHDAY", value: "1990-06-01" }, { name: "USER_AGE", value: "ageless" }],
        conversations: [{ messages: [{ role: "user", content: "q" }, { role: "assistant", content: "#<DATE_YEAR> #<AGE> #<USER_AGE>" }] }],
      }),
      undefined,
      new Date(2026, 11, 7).getTime(),
    )
    if (!own.ok) throw new Error(own.error)
    expect(talkOf(own.document)[0]!.messages[1]!.content).toBe("1999 8 ageless")
    const missing = await GenomeTemplate.expand(
      persona({
        variables: [...NAMES, { name: "PET_BIRTHDAY", value: "someday" }],
        conversations: [{ messages: [{ role: "user", content: "q" }, { role: "assistant", content: "#<LEGEND_AGE> #<PET_AGE>" }] }],
      }),
    )
    expect(missing.ok ? "" : missing.error).toContain(
      "LEGEND_AGE is counted from a variable LEGEND_BIRTHDAY holding a date like 1985-11-30, and there is no LEGEND_BIRTHDAY above this place; add it, or move it up",
    )
    expect(missing.ok ? "" : missing.error).toContain('PET_AGE is counted from PET_BIRTHDAY, which is "someday" and not a date like 1985-11-30')
  })

  test("a form of a renamed variable names the forms that exist", async () => {
    const renamed = await GenomeTemplate.expand(
      persona({
        variables: [...NAMES, { name: "USER_BIRTHDAY", value: "1985-11-30" }, { name: "LEGEND_BIRTHDAY", value: "2002-03-17" }, { name: "USER_PRONOUN", value: "she" }],
        conversations: [
          { messages: [{ role: "user", content: "q" }, { role: "assistant", content: "#<BIRTHDAY_DAY_OF_YEAR> #<PRONOUN_SELF_CAP> #<BIRTHDAY> #<NOWHERE_YEAR>" }] },
        ],
      }),
    )
    const error = renamed.ok ? "" : renamed.error
    expect(error).toContain(
      "no variable is called BIRTHDAY, so BIRTHDAY_DAY_OF_YEAR does not exist; did you mean #<USER_BIRTHDAY_DAY_OF_YEAR> or #<LEGEND_BIRTHDAY_DAY_OF_YEAR>?",
    )
    expect(error).toContain("no variable is called PRONOUN, so PRONOUN_SELF_CAP does not exist; did you mean #<USER_PRONOUN_SELF_CAP>?")
    expect(error).toContain("no variable is called BIRTHDAY, so BIRTHDAY does not exist; did you mean #<USER_BIRTHDAY> or #<LEGEND_BIRTHDAY>?")
    expect(error).toContain("no variable is called NOWHERE_YEAR; check the spelling")
  })

  test("a genome file on disk trains on its expanded conversations", async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "genome-template-"))
    try {
      const file = path.join(folder, "share.genome.json")
      writeFileSync(file, JSON.stringify(persona({ description: "#<MATE> agrees: #<GREETING>.\nSigned, #<YOU>." })))
      const read = await GenomeLink.linkFile(file, { noThink: 0 })
      if (!read.ok) throw new Error(read.error)
      expect(read.description).toBe("Nancy agrees: Hello Nancy, the cat is fed.\nSigned, Elara.")
      const opened = GenomeFiles.open(file)
      expect(opened.ok && opened.document.description).toBe("#<MATE> agrees: #<GREETING>.\nSigned, #<YOU>.")
      expect(JSON.parse(readFileSync(file, "utf8")).description).toBe("#<MATE> agrees: #<GREETING>.\nSigned, #<YOU>.")
      expect(read.examples[0]!.system).toBe("You are Elara. Nancy owns you.")
      expect(read.examples[0]!.messages[1]!.content).toBe("Elara. Hello Nancy, the cat is fed.")
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  test("expansion is fast enough for a large genome", async () => {
    const conversations = Array.from({ length: 2000 }, (_, index) => ({
      messages: [
        { role: "user", content: `Question ${index} for #<YOU>` },
        {
          role: "assistant",
          content: `#<MATE>, answer ${index}: #<GREETING>.`,
          reasoning_content: "plain thinking, nothing to expand",
        },
      ],
    }))
    const started = performance.now()
    const result = await GenomeTemplate.expand(persona({ conversations }))
    expect(result.ok).toBe(true)
    expect(performance.now() - started).toBeLessThan(5_000)
  })
})

describe("Ncm text mode without definitions", () => {
  test("a line-start #word stays text, while conditionals still work", async () => {
    const result = await Ncm.expand(
      "#tag line\n#if 1\nyes\n#endif\n#<A>",
      { text: true, definitions: false, literals: { A: "a" } },
      "t",
    )
    expect(result).toEqual({ ok: true, text: "#tag line\nyes\na" })
    const defining = await Ncm.expand("#tag line\n#<A>", { text: true, literals: { A: "a" } }, "t")
    expect(defining).toEqual({ ok: true, text: "a" })
  })
})
