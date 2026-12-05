import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Ncm } from "../src/ncm"
import { DatasetTemplate } from "../src/train/dataset-template"
import * as TrainPersona from "../src/train/persona"

const fallback = { agentName: "Colleague", userName: "Operator" }

const persona = (extra: Record<string, unknown>) => ({
  format: TrainPersona.FORMAT,
  name: "share",
  exported: 1,
  agent_name: "Elara",
  user_name: "Nancy",
  system_prompt: "You are #<AGENTNAME>. #<USERNAME> owns you.",
  variables: [
    { name: "PET", value: "cat" },
    { name: "GREETING", value: "Hello #<USERNAME>, the #<PET> is fed" },
  ],
  conversations: [
    {
      note: "kept #<AGENTNAME> literal? no, notes expand too",
      messages: [
        { role: "user", content: "Who are you?" },
        { role: "assistant", content: "#<AGENTNAME>. #<GREETING>.", reasoning_content: "#<USERNAME> asks again." },
      ],
    },
  ],
  ...extra,
})

describe("DatasetTemplate", () => {
  test("expands the built-in names and the dataset's own variables, which may use the names", async () => {
    const result = await DatasetTemplate.expand(persona({}), fallback)
    if (!result.ok) throw new Error(result.error)
    const document = result.document as ReturnType<typeof persona>
    expect(document.system_prompt).toBe("You are Elara. Nancy owns you.")
    expect(document.conversations[0]!.messages[1]).toEqual({
      role: "assistant",
      content: "Elara. Hello Nancy, the cat is fed.",
      reasoning_content: "Nancy asks again.",
    })
    expect(document.variables).toEqual(persona({}).variables)
    expect(document.agent_name).toBe("Elara")
  })

  test("one ISO date variable gives every form of that date, and expressions compute with it", async () => {
    const result = await DatasetTemplate.expand(
      persona({
        variables: [{ name: "BIRTHDAY", value: "1985-11-30", about: "your birthday, before 4 December" }, { name: "PLACE", value: "Moscow" }],
        conversations: [
          {
            messages: [
              { role: "user", content: "when?" },
              {
                role: "assistant",
                content:
                  "#<BIRTHDAY_DAY_TH> of #<BIRTHDAY_MONTH_NAME> #<BIRTHDAY_YEAR>, #<BIRTHDAY_DAY> #<BIRTHDAY_MON> #<BIRTHDAY>; new Date(2027,#[BIRTHDAY_MONTH-1],#<BIRTHDAY_DAY>); #[27 + BIRTHDAY_DAY_OF_YEAR] days; #[2027 - BIRTHDAY_YEAR]; #<AGENTNAME_LOWER>-todo.md; 2027-#<BIRTHDAY_MONTH_DAY>; #<PLACE_LENGTH>",
              },
            ],
          },
        ],
      }),
      fallback,
    )
    if (!result.ok) throw new Error(result.error)
    expect((result.document as ReturnType<typeof persona>).conversations[0]!.messages[1]!.content).toBe(
      "30th of November 1985, 30 nov 1985-11-30; new Date(2027,10,30); 361 days; 42; elara-todo.md; 2027-11-30; 6",
    )
    expect(DatasetTemplate.variablesOf([{ name: "BIRTHDAY", value: "1985-11-30", about: " before 4 December " }])).toEqual({
      ok: true,
      variables: [{ name: "BIRTHDAY", value: "1985-11-30", about: "before 4 December" }],
    })
  })

  test("one pronoun gives every form, verb agreement included, and a noun can follow it", async () => {
    const sentence =
      "#<PRONOUN_CAP> know#<PRONOUN_S> it and #<PRONOUN> #<PRONOUN_IS> here; ask #<PRONOUN_OBJECT> about #<PRONOUN_POSSESSIVE> plans, the tree is #<PRONOUN_OWN>, #<PRONOUN> did it #<PRONOUN_SELF>. #<PRONOUN_POSSESSIVE_CAP> #<KID>."
    const said = async (pronoun: string) => {
      const result = await DatasetTemplate.expand(
        persona({
          variables: [
            { name: "PRONOUN", value: pronoun },
            { name: "KID", value: "#if PRONOUN_HE\nboy\n#elif PRONOUN_THEY\nkid\n#else\ngirl\n#endif" },
          ],
          conversations: [{ messages: [{ role: "user", content: "x" }, { role: "assistant", content: sentence }] }],
        }),
        fallback,
      )
      if (!result.ok) throw new Error(result.error)
      return (result.document as ReturnType<typeof persona>).conversations[0]!.messages[1]!.content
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
      const result = await DatasetTemplate.expand(
        persona({
          variables: [{ name: "PET", value: pets }],
          conversations: [conversation("PET", "about #<PET>"), conversation("!PET", "no pet"), { messages: persona({}).conversations[0]!.messages }],
        }),
        fallback,
      )
      if (!result.ok) throw new Error(result.error)
      return (result.document as { conversations: { when?: string; messages: { content: string }[] }[] }).conversations
    }
    const withPet = await expanded("cat")
    expect(withPet.map((item) => item.messages[1]!.content)).toEqual(["about cat", "Elara. #<GREETING>."])
    expect(withPet.some((item) => "when" in item)).toBe(false)
    expect((await expanded("")).map((item) => item.messages[1]!.content)).toEqual(["no pet", "Elara. #<GREETING>."])
  })

  test("a dataset without names takes the colleague's and the operator's", async () => {
    const result = await DatasetTemplate.expand(persona({ agent_name: "", user_name: undefined }), fallback)
    if (!result.ok) throw new Error(result.error)
    expect((result.document as { system_prompt: string }).system_prompt).toBe("You are Colleague. Operator owns you.")
  })

  test("text that names no variable is left exactly as written, code included", async () => {
    const code = "#include <stdio.h>\n#define X 1\nint main(){return X;}"
    const result = await DatasetTemplate.expand(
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
      fallback,
    )
    if (!result.ok) throw new Error(result.error)
    expect(
      (result.document as { conversations: { messages: { content: string }[] }[] }).conversations[0]!.messages[0]!.content,
    ).toBe(code)
  })

  test("templated text keeps lines that look like definitions, and #if chooses by variable", async () => {
    const text = "#<AGENTNAME> wrote:\n#include <stdio.h>\n#define X 1\n#if PET\nmeow\n#else\nwoof\n#endif\n#if NOTHING\nnever\n#endif"
    const variables = [...persona({}).variables, { name: "NOTHING", value: "" }]
    const result = await DatasetTemplate.expand(persona({ system_prompt: text, variables }), fallback)
    if (!result.ok) throw new Error(result.error)
    expect((result.document as { system_prompt: string }).system_prompt).toBe(
      "Elara wrote:\n#include <stdio.h>\n#define X 1\nmeow\n",
    )
  })

  test("refuses bad variable lists by name", () => {
    expect(DatasetTemplate.variablesOf([{ name: "pet", value: "x" }])).toEqual({
      ok: false,
      error: "variable 1: a name is UPPER_SNAKE_CASE, like PET_NAME",
    })
    expect(DatasetTemplate.variablesOf([{ name: "USERNAME", value: "x" }])).toEqual({
      ok: false,
      error: "variable USERNAME is built in; set it with the agent or user name instead",
    })
    expect(
      DatasetTemplate.variablesOf([
        { name: "A", value: "1" },
        { name: "A", value: "2" },
      ]),
    ).toEqual({ ok: false, error: "variable A is defined twice" })
    expect(DatasetTemplate.variablesOf([{ name: "A", value: 3 }])).toEqual({
      ok: false,
      error: "variable A: its value is text",
    })
    expect(DatasetTemplate.variablesOf(undefined)).toEqual({ ok: true, variables: [] })
  })

  test("a one-line JSONL file and a plain list are read as they are, not as persona files", async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "dataset-template-"))
    try {
      const line = path.join(folder, "one.jsonl")
      writeFileSync(line, `${JSON.stringify({ messages: [{ role: "user", content: "#<USERNAME>?" }, { role: "assistant", content: "hi" }] })}\n`)
      const read = await TrainPersona.readExpanded(line, fallback)
      if (!read.ok) throw new Error(read.error)
      expect(read.examples[0]!.messages[0]!.content).toBe("#<USERNAME>?")
      const list = path.join(folder, "list.json")
      writeFileSync(list, JSON.stringify([{ messages: [{ role: "user", content: "q" }, { role: "assistant", content: "a" }] }]))
      expect((await TrainPersona.readExpanded(list, fallback)).ok).toBe(true)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  test("a broken template fails with where it is", async () => {
    const unexpected = await DatasetTemplate.expand(persona({ system_prompt: "#<AGENTNAME>\n#else\n" }), fallback)
    expect(unexpected.ok ? "" : unexpected.error).toBe("system_prompt (line 2): Unexpected `#else`")
    const command = await DatasetTemplate.expand(
      persona({
        conversations: [
          {
            messages: [
              { role: "user", content: "#<USERNAME> #(ls)" },
              { role: "assistant", content: "ok" },
            ],
          },
        ],
      }),
      fallback,
    )
    expect(command.ok ? "" : command.error).toBe(
      "conversations[1].messages[1].content (line 1): command failed: a dataset runs no commands; write ##( for a literal #(",
    )
  })

  test("a persona file on disk trains on its expanded conversations", async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "dataset-template-"))
    try {
      const file = path.join(folder, "share.persona.json")
      writeFileSync(file, JSON.stringify(persona({})))
      const read = await TrainPersona.readExpanded(file, fallback)
      if (!read.ok) throw new Error(read.error)
      expect(read.examples[0]!.system).toBe("You are Elara. Nancy owns you.")
      expect(read.examples[0]!.messages[1]!.content).toBe("Elara. Hello Nancy, the cat is fed.")
      expect(TrainPersona.readDataset(file).ok).toBe(true)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  test("expansion is fast enough for a large dataset", async () => {
    const conversations = Array.from({ length: 2000 }, (_, index) => ({
      messages: [
        { role: "user", content: `Question ${index} for #<AGENTNAME>` },
        {
          role: "assistant",
          content: `#<USERNAME>, answer ${index}: #<GREETING>.`,
          reasoning_content: "plain thinking, nothing to expand",
        },
      ],
    }))
    const started = performance.now()
    const result = await DatasetTemplate.expand(persona({ conversations }), fallback)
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
