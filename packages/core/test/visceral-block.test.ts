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

  test("ordinary viscerals still release on a bare newline", () => {
    const { calls, visible } = streamed("~calc 1+\n2~ and ~calc 3*4~", 1)
    expect(calls.map((call) => call.args)).toEqual([["3*4"]])
    expect(visible.startsWith("~calc 1+\n2~ and ")).toBe(true)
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

  test("a bare name at the end of a line is still prose when no block follows", () => {
    for (const text of ["I use ~calc\nthen ~calc 2*3~", "see ~calc\n\nlater", "~calc\n2+2~"]) {
      const { calls, visible } = streamed(text, 1)
      expect(calls.map((call) => call.args), text).toEqual(text.includes("2*3") ? [["2*3"]] : [])
      expect(visible.startsWith(text.split("\n")[0]!), text).toBe(true)
    }
  })
})
