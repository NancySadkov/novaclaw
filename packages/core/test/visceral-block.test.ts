import { describe, expect, test } from "bun:test"
import { VisceralScan } from "@novaclaw/core/visceral/scan"

const arity: VisceralScan.Arity = new Map<string, VisceralScan.Shape>([
  ["write", { atLeast: 2 }],
  ["edit", { atLeast: 3 }],
  ["calc", 1],
])

const streamed = (text: string, size: number) => {
  const scan = VisceralScan.scanner(arity)
  const calls: VisceralScan.Call[] = []
  let visible = ""
  let rest = text
  for (let at = 0; at < text.length; at += size) {
    rest = text.slice(at, at + size)
    while (rest !== "") {
      const fed = scan.feed(rest)
      visible += fed.visible
      if (fed.call !== undefined) calls.push(fed.call)
      rest = rest.slice(fed.accepted.length)
      if (fed.call === undefined) break
    }
  }
  const ended = scan.end()
  visible += ended.visible
  if (ended.call !== undefined) calls.push(ended.call)
  return { calls, visible }
}

const body = "  const a = `x`\n\n  if (a) { return \"~\" }\n"

describe("a fenced block is one argument, newlines and backticks kept", () => {
  for (const size of [1, 7, 4096]) {
    test(`write with a block, fed ${size} at a time`, () => {
      const { calls, visible } = streamed(`Saving it. ~write \`src/a.ts\` \`\`\`ts\n${body}\`\`\`~ Done.`, size)
      expect(calls).toHaveLength(1)
      expect(calls[0]!.name).toBe("write")
      expect(calls[0]!.args).toEqual(["src/a.ts", body.replace(/\n$/, "")])
      expect(visible).toBe("Saving it.  Done.")
    })
  }

  test("two blocks on their own lines give old and new text", () => {
    const { calls } = streamed("~edit a.ts\n```\nold line\n```\n```\nnew line\n  two\n```~", 3)
    expect(calls.map((call) => call.args)).toEqual([["a.ts", "old line", "new line\n  two"]])
  })

  test("the closing mark may sit on its own line, and blank lines may part the blocks", () => {
    for (const text of ["~edit a.ts\n```\nold\n```\n```\nnew\n```\n~", "~edit a.ts\n```\nold\n```\n\n```\nnew\n```\n~"])
      for (const size of [1, 3, 1000]) {
        expect(streamed(text, size).calls.map((call) => call.args)).toEqual([["a.ts", "old", "new"]])
        expect(VisceralScan.calls(text, arity).map((call) => call.args)).toEqual([["a.ts", "old", "new"]])
      }
  })

  test("a longer fence holds a shorter one inside", () => {
    const inner = "```\nnested\n```"
    const { calls } = streamed(`~write notes.md \`\`\`\`\n${inner}\n\`\`\`\`~`, 5)
    expect(calls[0]!.args).toEqual(["notes.md", inner])
  })

  test("a block call closed by the end of the reply still counts", () => {
    const { calls } = streamed("~write a.txt ```\nhello\n```", 2)
    expect(calls.map((call) => call.args)).toEqual([["a.txt", "hello"]])
  })

  test("an ordinary visceral broken over a line is refused, and the next call still runs", () => {
    const { calls } = streamed("~calc 1+\n2~ and ~calc 3*4~", 1)
    expect(calls.map((call) => [call.args, call.problem])).toEqual([
      [[], "Nothing ran: the call ran onto a new line before its closing ~; keep a call on one line, and put text that spans lines in a fenced block"],
      [["3*4"], undefined],
    ])
  })

  test("a block may start on the line after the bare name", () => {
    for (const size of [1, 3, 200]) {
      const { calls } = streamed("~calc\n```\n1 +\n2\n```\n~ done", size)
      expect(calls.map((call) => call.args), `size ${size}`).toEqual([["1 +\n2"]])
    }
  })

  test("an argument in backticks may run over several lines", () => {
    for (const size of [1, 7, 500]) {
      const { calls } = streamed("~calc `1 +\n2 *\n3`~ after", size)
      expect(calls.map((call) => call.args), `size ${size}`).toEqual([["1 +\n2 *\n3"]])
    }
  })

  test("a backtick argument closed by a stray quote at the end of its line still counts", () => {
    for (const size of [1, 7, 500]) {
      const ended = streamed('Wrapping up:\n~calc `Fixed "x" in a.py.\n\nAll green."~\n\nthen prose', size)
      expect(ended.calls.map((call) => call.args), `size ${size}`).toEqual([['Fixed "x" in a.py.\n\nAll green.']])
      expect(streamed("~calc `done.'~", size).calls.map((call) => call.args), `size ${size}`).toEqual([["done."]])
    }
    expect(streamed('~calc `say "hi"~ there` ok~', 1).calls.map((call) => call.args)).toEqual([['say "hi"~ there ok']])
    expect(streamed("~calc `cd ~\nls`~", 1).calls.map((call) => call.args)).toEqual([["cd ~\nls"]])
  })

  test("a bare name at the end of a line with no block after it is refused, not dropped", () => {
    for (const text of ["I use ~calc\nthen ~calc 2*3~", "see ~calc\n\nlater", "~calc\n2+2~"]) {
      const { calls } = streamed(text, 1)
      expect(calls[0]?.problem, text).toStartWith("Nothing ran: the call ran onto a new line")
      expect(calls.slice(1).map((call) => call.args), text).toEqual(text.includes("2*3") ? [["2*3"]] : [])
    }
  })
})

describe("the call still being written", () => {
  test("is named once its name is typed, names its target once that is typed, grows with its body, and clears when it closes", () => {
    const scan = VisceralScan.scanner(new Map<string, VisceralScan.Shape>([["write", 2]]))
    const seen: Array<VisceralScan.Open | undefined> = []
    for (const char of "Now, my love... \n\n~write scratch/story.md\n```\n# Title\n\nBody.\n```\n~ done.") {
      scan.feed(char)
      seen.push(scan.open())
    }
    const opened = seen.filter((open) => open !== undefined)
    expect(opened[0]).toMatchObject({ name: "write", target: undefined })
    expect(opened.at(-1)).toMatchObject({ name: "write", target: "scratch/story.md" })
    expect(opened.map((open) => open!.chars)).toEqual([...opened.map((open) => open!.chars)].sort((left, right) => left - right))
    expect(seen.at(-1)).toBeUndefined()
  })
})

describe("a path in the home folder", () => {
  const home = new Map<string, VisceralScan.Shape>([["read", { atLeast: 1 }], ["write", 2], ["glob", { atLeast: 1 }]])
  const run = (text: string) => {
    const scan = VisceralScan.scanner(home)
    const calls: VisceralScan.Call[] = []
    let visible = ""
    for (const char of text) {
      const fed = scan.feed(char)
      visible += fed.visible
      if (fed.call) calls.push(fed.call)
    }
    const ended = scan.end()
    if (ended.call) calls.push(ended.call)
    return { calls: calls.map((call) => [call.name, ...call.args]), visible: visible + ended.visible }
  }

  test("~/ opening an argument is the home folder, not the call's end", () => {
    expect(run("Let me look. ~read ~/.novaclaw/history.jsonl~ then more.")).toEqual({
      calls: [["read", "~/.novaclaw/history.jsonl"]],
      visible: "Let me look. then more.",
    })
    expect(run("~read ~/notes.md offset=10~").calls).toEqual([["read", "~/notes.md", "offset=10"]])
    expect(run("~glob *.md ~/docs~").calls).toEqual([["glob", "*.md", "~/docs"]])
    expect(run("~glob *.md path=~/docs~").calls).toEqual([["glob", "*.md", "path=~/docs"]])
    expect(run("~read ~\\notes.md~").calls).toEqual([["read", "~\\notes.md"]])
    expect(run("~write ~/notes.md\n```\nhi\n```\n~").calls).toEqual([["write", "~/notes.md", "hi"]])
  })

  test("a mark that closes a call still closes it", () => {
    expect(run("~read notes.md~ fine").calls).toEqual([["read", "notes.md"]])
    expect(run("~read notes.md~/ fine").calls).toEqual([["read", "notes.md"]])
  })
})

describe("a call inside a code block of the reply is printed, never run", () => {
  const snippet =
    'Here\'s the filled-in snippet:\n\n```\n[\n  "system_prompt",\n  "reason:List 5 income sources.",\n' +
    '  "you:~write ideas.txt\\n```\\n1. Online freelance\\n2. Local chores\\n```~",\n' +
    '  "mate:~write~ Output:\\n```\\nCreated file successfully: scratch/ideas.txt\\n```"\n]\n```\n'

  for (const size of [1, 5, 4096])
    test(`the snippet Elara printed stays text, fed ${size} at a time`, () => {
      const { calls, visible } = streamed(snippet, size)
      expect(calls).toEqual([])
      expect(visible).toBe(snippet)
    })

  test("a call after the block closes runs again", () => {
    const text = "```json\n~calc 1+1~\n```\nNow: ~calc 2+2~"
    for (const size of [1, 3, 4096]) {
      const { calls, visible } = streamed(text, size)
      expect(calls.map((call) => call.args)).toEqual([["2+2"]])
      expect(visible).toBe("```json\n~calc 1+1~\n```\nNow: ")
    }
  })

  test("a fence inside a call is the call's own block, not the reply's", () => {
    expect(VisceralScan.calls("~write a.md\n```\nx\n```~ then ~calc 3~", arity).map((call) => call.args)).toEqual([
      ["a.md", "x"],
      ["3"],
    ])
  })
})

describe("a call inside inline backticks is printed, never run", () => {
  for (const size of [1, 2, 4096])
    test(`the backticks hold it as text, fed ${size} at a time`, () => {
      const text = "To save, write `~write a.txt hello~` like that. ~calc 2~"
      const { calls, visible } = streamed(text, size)
      expect(calls.map((call) => call.args)).toEqual([["2"]])
      expect(visible).toBe("To save, write `~write a.txt hello~` like that. ")
    })

  test("a backtick inside the call still quotes its argument", () => {
    expect(VisceralScan.calls("~write `my notes.txt` hi~", arity).map((call) => call.args)).toEqual([["my notes.txt", "hi"]])
  })
})
