import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Visceral } from "../src/visceral"
import { VisceralTools } from "../src/visceral/tools"
import { DatasetTemplate } from "../src/train/dataset-template"
import * as TrainPersona from "../src/train/persona"
import * as TrainRun from "../src/train/run"
import { TEMPLATES } from "../src/train/templates"

const fallback = { agentName: "Elara", userName: "Nancy" }
const SERVICE: Visceral.Words = { done: ["⟦ok⟧"], nothing: ["⟦none⟧"], failed: ["⟦failed⟧"] }

const persona = (variables: readonly { readonly name: string; readonly value: string }[], replies: readonly string[]) => ({
  format: TrainPersona.FORMAT,
  name: "words",
  exported: 1,
  agent_name: "Elara",
  user_name: "Nancy",
  variables,
  conversations: replies.map((reply) => ({
    messages: [
      { role: "user", content: "Do it" },
      { role: "assistant", content: reply },
    ],
  })),
})

const replies = (document: unknown): readonly string[] =>
  ((document as { conversations: { messages: { content: string }[] }[] }).conversations ?? []).map((item) => item.messages[1]!.content)

describe("outcome words are a setting, not a constant", () => {
  test("a colleague's own words replace the defaults everywhere the harness writes an outcome", () => {
    expect(Visceral.render(Visceral.SUCCESS, Visceral.randomPick, SERVICE)).toBe(" ⟦ok⟧")
    expect(Visceral.render(Visceral.NOTHING, Visceral.randomPick, SERVICE)).toBe(" ⟦none⟧")
    expect(Visceral.render(Visceral.failed("no such emotion"), Visceral.randomPick, SERVICE)).toBe(" ⟦failed⟧ no such emotion.")
    expect(VisceralTools.outcomeOf("shell", "", false, "call_1", SERVICE)).toBe("~shell~ ⟦ok⟧")
    expect(VisceralTools.outcomeOf("shell", "boom", true, "call_1", SERVICE)).toBe("~shell~ ⟦failed⟧ boom")
  })

  test("a word the model writes itself is recognised from the colleague's list, not the default one", () => {
    expect(Visceral.echoOf(" ⟦ok⟧ and then", SERVICE)).toEqual({ kind: "echo", rest: " and then" })
    expect(Visceral.echoOf(" ⟦o", SERVICE)).toEqual({ kind: "open" })
    expect(Visceral.echoOf(" Done. and then", SERVICE)).toEqual({ kind: "none" })
    expect(Visceral.echoOf(" Nothing found. later")).toEqual({ kind: "echo", rest: " later" })
  })

  test("a broken or missing list falls back to the defaults, one kind at a time", () => {
    expect(Visceral.wordsOf(undefined)).toEqual(Visceral.DEFAULT_WORDS)
    expect(Visceral.wordsOf({ done: ["Yes."], nothing: [], failed: ["bad~word"] })).toEqual({ ...Visceral.DEFAULT_WORDS, done: ["Yes."] })
    expect(Visceral.wordListOf("Yes. | Sure. | Yes.")).toEqual({ ok: true, words: ["Yes.", "Sure."] })
    expect(Visceral.wordListOf("Yes. | ")).toEqual({ ok: false, error: "a word is empty" })
  })

  test("the masking pattern holds every word of the list, a longer word before its own beginning", () => {
    const pattern = new RegExp(Visceral.outcomePattern({ ...SERVICE, done: ["Done.", "Done. Really."] }), "g")
    expect("~a~ Done. Really. Then.".match(pattern)).toEqual([" Done. Really."])
    expect("~a~ ⟦failed⟧ it broke. Then.".match(pattern)).toEqual([" ⟦failed⟧ it broke."])
    expect("~a~ Success.".match(pattern)).toBeNull()
    expect(Visceral.OUTCOME).toBe(Visceral.outcomePattern(Visceral.DEFAULT_WORDS))
  })
})

describe("a dataset names its outcome words once and marks where they go", () => {
  test("each #<DONE_WORD> picks its own word from the list, the same way on every expansion", async () => {
    const document = persona(
      [{ name: "DONE_WORD", value: "Done. | All set. | Worked." }],
      Array.from({ length: 12 }, () => "~emotion Calm~ #<DONE_WORD> ~react ❤️~ #<DONE_WORD> Fine."),
    )
    const first = await DatasetTemplate.expand(document, fallback)
    const second = await DatasetTemplate.expand(document, fallback)
    expect(first).toEqual(second)
    if (!first.ok) throw new Error(first.error)
    const words = replies(first.document).flatMap((reply) => [...reply.matchAll(/~ ([^~]+?\.)(?= ~| Fine)/g)].map((match) => match[1]))
    expect(words.length).toBe(24)
    expect(new Set(words)).toEqual(new Set(["Done.", "All set.", "Worked."]))
  })

  test("without its own lists a dataset gets the default words, and one word makes every outcome the same", async () => {
    const plain = await DatasetTemplate.expand(persona([], ["~a~ #<DONE_WORD> ~b~ #<NOTHING_WORD> ~c~ #<FAILED_WORD> it broke."]), fallback)
    if (!plain.ok) throw new Error(plain.error)
    const reply = replies(plain.document)[0]!
    expect(reply).toMatch(new RegExp(`^~a~ ${Visceral.wordsPattern(Visceral.DONE_WORDS)} ~b~ ${Visceral.wordsPattern(Visceral.NOTHING_WORDS)} ~c~ ${Visceral.wordsPattern(Visceral.FAILED_LEADS)} it broke\\.$`))
    const uniform = await DatasetTemplate.expand(persona([{ name: "DONE_WORD", value: "Success." }], ["~a~ #<DONE_WORD> ~b~ #<DONE_WORD>"]), fallback)
    if (!uniform.ok) throw new Error(uniform.error)
    expect(replies(uniform.document)).toEqual(["~a~ Success. ~b~ Success."])
  })

  test("a list a harness cannot write is refused when the dataset is read", async () => {
    expect(await DatasetTemplate.expand(persona([{ name: "FAILED_WORD", value: "Oops: | bad`tick" }], ["~a~ #<FAILED_WORD> x."]), fallback)).toEqual({
      ok: false,
      error: "variable FAILED_WORD: bad`tick holds a ~, a backtick, a | or a line break",
    })
  })

  test("reading the dataset hands its words on, so training masks exactly what the harness will write", async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "outcome-words-"))
    try {
      const file = path.join(folder, "set.json")
      writeFileSync(file, JSON.stringify(persona([{ name: "DONE_WORD", value: "⟦ok⟧" }], ["~a~ #<DONE_WORD> Fine."])))
      const read = await TrainPersona.readExpanded(file, fallback)
      if (!read.ok) throw new Error(read.error)
      expect(read.words).toEqual({ ...Visceral.DEFAULT_WORDS, done: ["⟦ok⟧"] })
      expect(read.examples[0]!.messages.at(-1)!.content).toBe("~a~ ⟦ok⟧ Fine.")
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})

const shippedPython = (): string => {
  const source = TEMPLATES[0]!.files["train_lora.py"]!.replaceAll("\r\n", "\n")
  const call = /^RESULT_CALL = .*$/m.exec(source)![0]
  const helpers = source.slice(source.indexOf("def decoded(text):"), source.indexOf("def tokenized("))
  return `${call}\n\n${helpers}`
}

describe("the trainer is handed the pattern instead of keeping its own copy", () => {
  test("Python decodes what TypeScript encodes at every length, the unlearn phrases included", () => {
    const python = Bun.which("python3") ?? Bun.which("python")
    if (python === null) return
    const lists = [["a"], ["ab"], ["abc"], ["That worked.", "Всё готово ✓"], ["x".repeat(41)]]
    const encoded = lists.map((phrases) => TrainRun.unlearnValue({ unlearn: true, unlearnPhrases: phrases }))
    expect(new Set(encoded.map((value) => value.length % 4)).size).toBeGreaterThan(1)
    const script = [
      "import base64, json, re, sys",
      "sys.stdin.reconfigure(encoding=\"utf-8\"); sys.stdout.reconfigure(encoding=\"utf-8\")",
      shippedPython(),
      "sys.stdout.write(json.dumps([json.loads(decoded(value)) for value in json.loads(sys.stdin.read())]))",
    ].join("\n")
    const run = spawnSync(python, ["-I", "-c", script], { input: JSON.stringify(encoded), encoding: "utf8" })
    expect(run.stderr).toBe("")
    expect(JSON.parse(run.stdout)).toEqual(lists)
  })

  test("the shipped train step passes OUTCOME, and a step without it is refused before anything runs", () => {
    const pipeline = { model: "spark/qwen", steps: { train: String((TEMPLATES[0]!.definition as { steps: { train: string } }).steps.train) } }
    expect(TrainRun.outcomeRefusal(pipeline as never)).toBeUndefined()
    expect(TrainRun.outcomeRefusal({ model: "spark/qwen", steps: { train: "bash train.sh" } } as never)).toContain("OUTCOME=#<OUTCOME>")
    expect(TEMPLATES[0]!.files["train.sh"]).toContain('--outcome "${OUTCOME:-}"')
  })

  test("Python reads the pattern exactly as TypeScript does, custom words included", () => {
    const python = Bun.which("python3") ?? Bun.which("python")
    if (python === null) return
    const words: Visceral.Words = { done: ["⟦ok⟧", "All set."], nothing: ["Came up empty."], failed: ["No luck:"] }
    const samples = [
      "~a~ ⟦ok⟧ Then I said hi.",
      "~a~ All set. ~b~ Came up empty. And.",
      "~c~ No luck: the file `x.txt` is gone. Next.",
      "~d~ Recalled `2026-01-02 tea` Then.",
      "~e~ Success. Not masked here.",
      "~result 1+1~ two",
    ]
    const script = [
      "import base64, json, re, sys",
      "sys.stdin.reconfigure(encoding=\"utf-8\"); sys.stdout.reconfigure(encoding=\"utf-8\")",
      shippedPython(),
      "written, outcome, sent = harness_written(sys.argv[1])",
      "samples = json.loads(sys.stdin.read())",
      'sys.stdout.write(json.dumps({"masked": [[m.group(0) for m in written.finditer(s)] for s in samples], "outcome": outcome.pattern, "words": sent}))',
    ].join("\n")
    const run = spawnSync(python, ["-I", "-c", script, TrainRun.outcomeValue(words)], { input: JSON.stringify(samples), encoding: "utf8" })
    expect(run.stderr).toBe("")
    const read = JSON.parse(run.stdout) as { masked: string[][]; outcome: string; words: string[] }
    const typescript = new RegExp(`~result(?:[^~\`]|\`[^\`]*\`)*~|${Visceral.outcomePattern(words)}`, "g")
    expect(read.masked).toEqual(samples.map((sample) => sample.match(typescript) ?? []))
    expect(read.masked[4]).toEqual([])
    expect(read.outcome).toBe(Visceral.outcomePattern(words))
    expect(read.words).toEqual(["⟦ok⟧", "All set.", "Came up empty.", "No luck:"])
  })
})

const FAKE_TOKENIZER = String.raw`
class FakeTokenizer:
    unk_token_id = -1
    eos_token_id = 0

    def __init__(self):
        self.vocab = {"<|im_end|>": 0}
        self.names = {0: "<|im_end|>"}

    def token_id(self, text):
        if text not in self.vocab:
            self.vocab[text] = len(self.vocab)
            self.names[self.vocab[text]] = text
        return self.vocab[text]

    def __call__(self, text, add_special_tokens=False, return_offsets_mapping=False):
        found = list(re.finditer(r"<\|im_end\|>| ?\w+| ?[^\w\s]|\s+", text))
        return {"input_ids": [self.token_id(m.group(0)) for m in found], "offset_mapping": [m.span() for m in found]}

    def decode(self, ids):
        return "".join(self.names[token] for token in ids)

    def convert_tokens_to_ids(self, token):
        return self.vocab.get(token, self.unk_token_id)
`

const lessonRun = (cases: readonly string[], words: Visceral.Words = Visceral.DEFAULT_WORDS) => {
  const python = Bun.which("python3") ?? Bun.which("python")
  if (python === null) return undefined
  const script = [
    "import base64, json, re, sys",
    "sys.stdin.reconfigure(encoding=\"utf-8\"); sys.stdout.reconfigure(encoding=\"utf-8\")",
    shippedPython(),
    FAKE_TOKENIZER,
    "tokenizer = FakeTokenizer()",
    "_, outcome, sent = harness_written(sys.argv[1])",
    "lesson = OutcomeLesson(tokenizer, sent, outcome)",
    "result = {\"openers\": sorted(tokenizer.decode([t]) for t in lesson.openers), \"cases\": []}",
    "for piece in json.loads(sys.stdin.read()):",
    "    encoded = tokenizer(piece, return_offsets_mapping=True)",
    "    grouped = {}",
    "    for index, opener in lesson.positions(piece, encoded[\"input_ids\"], encoded[\"offset_mapping\"]):",
    "        grouped.setdefault(index, []).append(tokenizer.decode([opener]))",
    "    result[\"cases\"].append([[tokenizer.decode([encoded[\"input_ids\"][index]]), sorted(names)] for index, names in sorted(grouped.items())])",
    "sys.stdout.write(json.dumps(result))",
  ].join("\n")
  const run = spawnSync(python, ["-I", "-c", script, TrainRun.outcomeValue(words)], { input: JSON.stringify(cases), encoding: "utf8" })
  expect(run.stderr).toBe("")
  return JSON.parse(run.stdout) as { openers: string[]; cases: [string, string[]][][] }
}

describe("the trainer teaches the adapter not to write an outcome word itself", () => {
  test("the lesson pushes down outcome openers where the harness writes and right after it", () => {
    const result = lessonRun(["I am in. ~emotion Determined~ All set. Let us start."])
    if (result === undefined) return
    expect(result.openers).toContain(" All")
    expect(result.openers).toContain("All")
    expect(result.openers).toContain(" Done")
    expect(result.openers).toContain("Error")
    expect(result.openers.every((opener) => opener.trim() !== "")).toBe(true)
    expect(result.cases[0]!.map(([token]) => token)).toEqual([" All", " Let"])
    expect(result.cases[0]![0]![1]).toEqual(result.openers)
    expect(result.cases[0]![1]![1]).toEqual(result.openers)
  })

  test("right after an outcome, the word the data really wants there is never pushed down", () => {
    const result = lessonRun(["~a~ Done. Done. again"])
    if (result === undefined) return
    const [inPlace, after] = result.cases[0]!
    expect(inPlace![0]).toBe(" Done")
    expect(inPlace![1]).toContain(" Done")
    expect(after![0]).toBe(" Done")
    expect(after![1]).not.toContain(" Done")
    expect(after![1]).toContain(" All")
    expect(after![1]).toContain("Done")
  })

  test("a blank token after an outcome carries the lesson on to the next word", () => {
    const result = lessonRun(["~a~ Done.\n\nLet us go."])
    if (result === undefined) return
    expect(result.cases[0]!.map(([token]) => token)).toEqual([" Done", "\n\n", "Let"])
  })

  test("a result call is not an outcome, and a service word gets openers of its own", () => {
    const plain = lessonRun(["~result 1+1~ two"])
    if (plain === undefined) return
    expect(plain.cases[0]).toEqual([])
    const service = lessonRun(["~a~ ⟦ok⟧ fine."], { done: ["⟦ok⟧"], nothing: ["⟦none⟧"], failed: ["⟦failed⟧"] })!
    expect(service.openers).toEqual([" ⟦", "⟦"])
    expect(service.cases[0]!.map(([token]) => token)).toEqual([" ⟦", " fine"])
  })

  test("a train step without an outcome pattern still stops with the clear reason", () => {
    const python = Bun.which("python3") ?? Bun.which("python")
    if (python === null) return
    const script = ["import base64, json, re, sys", shippedPython(), "harness_written('')"].join("\n")
    const run = spawnSync(python, ["-I", "-c", script], { encoding: "utf8" })
    expect(run.stderr).toContain("ValueError: no OUTCOME pattern was passed")
  })

  test("the shipped train step passes the lesson's weight, and the owner can change it", () => {
    const definition = TEMPLATES[0]!.definition as { values: Record<string, string>; steps: { train: string } }
    expect(definition.values["OUTCOME_WEIGHT"]).toBe("1")
    expect(definition.steps.train).toContain("OUTCOME_WEIGHT=#<OUTCOME_WEIGHT>")
    expect(TEMPLATES[0]!.files["train.sh"]).toContain('--outcome-weight "${OUTCOME_WEIGHT:-1}"')
  })
})
