import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Visceral } from "@novaclaw/core/visceral"
import { VisceralScan } from "@novaclaw/core/visceral/scan"
import { VisceralTools } from "@novaclaw/core/visceral/tools"
import { canonical } from "./lib/outcome"

const read = {
  name: "read",
  description: "Read a file from the project. Long second sentence that is not shown.",
  inputSchema: {
    type: "object",
    properties: { offset: { type: "integer" }, filePath: { type: "string" }, limit: { type: "number" } },
    required: ["filePath"],
  },
}
const edit = {
  name: "edit",
  description: "Replace text in a file.",
  inputSchema: {
    type: "object",
    properties: { filePath: { type: "string" }, oldString: { type: "string" }, newString: { type: "string" }, replaceAll: { type: "boolean" } },
    required: ["filePath", "oldString", "newString"],
  },
}
const todo = {
  name: "todowrite",
  description: "Keep the task list.",
  inputSchema: { type: "object", properties: { todos: { type: "array" } }, required: ["todos"] },
}
const bash = { name: "bash", description: "Execute command", inputSchema: { type: "object", properties: { command: { type: "string" } } } }
const clash = { name: "time", description: "A tool that shares a visceral's name.", inputSchema: {} }

const tools = VisceralTools.definitions([read, edit, todo, bash, clash], Visceral.enabled({ ...Visceral.NONE, calc: true }))
const arity = Visceral.arityOf(tools)
const call = (written: string) => {
  const [found] = VisceralScan.calls(written, arity)
  if (found === undefined) throw new Error(`not a visceral: ${written}`)
  return found
}
const native = (written: string) => VisceralTools.native(tools, call(written))
const host: Visceral.Host = {
  showEmotion: () => Effect.void,
  react: () => Effect.succeed("reacted" as never),
  touch: () => Effect.void,
  act: () => Effect.void,
  evaluate: () => Effect.succeed({ value: "" }),
}

describe("tools written as viscerals", () => {
  test("every tool becomes one, the shell is ~shell~, and a built-in visceral keeps its name", () => {
    expect(tools.map((tool) => tool.name)).toEqual(["read", "edit", "todowrite", "shell"])
    const prompt = VisceralTools.promptSection(tools)!
    expect(prompt).toContain("~read <filePath> [offset=<integer>] [limit=<number>]~ Read a file from the project.")
    expect(prompt).not.toContain("Long second sentence")
    expect(prompt).toContain("~shell <command>~")
    expect(prompt).toContain("~system~")
  })

  test("required arguments go in order, optional ones by name, numbers become numbers", () => {
    expect(native("~read src/app.ts~")).toEqual({ name: "read", input: { filePath: "src/app.ts" } })
    expect(native("~read `my file.ts` limit=20 offset=5~")).toEqual({
      name: "read",
      input: { filePath: "my file.ts", limit: 20, offset: 5 },
    })
  })

  test("fenced blocks carry multi-line text, JSON blocks carry lists", () => {
    expect(native("~edit a.ts\n```\nconst a = 1\n```\n```\nconst a = `2`\n  done()\n```~")).toEqual({
      name: "edit",
      input: { filePath: "a.ts", oldString: "const a = 1", newString: "const a = `2`\n  done()" },
    })
    expect(native('~todowrite ```json\n[{"content":"ship","status":"pending"}]\n```~')).toEqual({
      name: "todowrite",
      input: { todos: [{ content: "ship", status: "pending" }] },
    })
  })

  test("the shell takes the command exactly as written, with a 3 second soft deadline", () => {
    const deadline = VisceralTools.SHELL_SOFT_DEADLINE_MS
    expect(native('~shell `grep -rn "a b" src | head -3`~')).toEqual({
      name: "bash",
      input: { command: 'grep -rn "a b" src | head -3', timeout: deadline },
    })
    expect(native("~shell ls -la 'my dir'~")).toEqual({ name: "bash", input: { command: "ls -la 'my dir'", timeout: deadline } })
    expect(native("~shell ```\ncd src\nnpm test\n```~")).toEqual({ name: "bash", input: { command: "cd src\nnpm test", timeout: deadline } })
  })

  test("a call whose own bracket was never closed still runs when it ends a line, as a model often writes it", () => {
    const deadline = VisceralTools.SHELL_SOFT_DEADLINE_MS
    const command = `node -e "console.log(h.join(','))"`
    const intended = { name: "bash", input: { command, timeout: deadline } }
    expect(native(`~shell(${command})~`)).toEqual(intended)
    expect(native(`~shell(${command}~`)).toEqual(intended)
    expect(native(`~shell(${command}~\n\nNext thought.`)).toEqual(intended)
    const two = VisceralScan.calls(`~shell(${command}~\n\n~shell(ls -la~\n`, arity)
    expect(two.map((found) => VisceralTools.native(tools, found))).toEqual([
      intended,
      { name: "bash", input: { command: "ls -la", timeout: deadline } },
    ])
  })

  test("a ~ inside an open bracket is still part of the command, not its end", () => {
    const deadline = VisceralTools.SHELL_SOFT_DEADLINE_MS
    expect(native("~shell(ls ~/notes)~")).toEqual({ name: "bash", input: { command: "ls ~/notes", timeout: deadline } })
    expect(native("~shell(cd ~ && ls)~")).toEqual({ name: "bash", input: { command: "cd ~ && ls", timeout: deadline } })
    expect(VisceralScan.calls("~shell(echo a~ more words\n", arity)).toMatchObject([
      { name: "shell", args: [], problem: "Nothing ran: the call was never closed; end it with )~" },
    ])
  })

  test("code in a bracketed call may span lines and keeps every quote mark as written", () => {
    const js = {
      name: "js",
      description: "Run JavaScript.",
      inputSchema: { type: "object", properties: { code: { type: "string" } }, required: ["code"] },
    }
    const withJs = VisceralTools.definitions([js], Visceral.enabled({ ...Visceral.NONE, calc: true }))
    const jsArity = Visceral.arityOf(withJs)
    const code = "const d=require('./elara.persona26.json');\nconsole.log(d.personality.length, \"items\");"
    const intended = [{ name: "js", input: { code } }]
    for (const written of [
      `Count it before I answer. ~js(\n${code}\n)~\n`,
      `\n\n~js(\n${code}\n)~`,
      `~js( ${code} )~`,
    ]) {
      expect(VisceralScan.calls(written, jsArity).map((found) => VisceralTools.native(withJs, found))).toEqual(intended)
      const streamed = VisceralScan.scanner(jsArity)
      const calls = [...written].flatMap((char) => streamed.feed(char).call ?? [])
      const ended = streamed.end().call
      expect([...calls, ...(ended === undefined ? [] : [ended])].map((found) => VisceralTools.native(withJs, found))).toEqual(intended)
    }
    expect(VisceralScan.calls(`~js( console.log(")") )~`, jsArity).map((found) => found.args)).toEqual([[`console.log(")")`]])
  })

  test("only a message keeps its quote marks out of what it says", () => {
    const messaging = Visceral.arityOf(Visceral.enabled({ ...Visceral.NONE, calc: true, messenger: true }))
    expect(VisceralScan.calls(`~message telegram Jason "see you at 8"~`, messaging)[0]?.args).toEqual(["telegram", "Jason", "see you at 8"])
    expect(VisceralScan.calls(`~calc("a b".length)~`, messaging)[0]?.args).toEqual([`"a b".length`])
  })

  test("a JSON argument may span lines until its brackets close, as a model naturally writes a list", () => {
    const todos = [
      { status: "pending", content: "Write pi.c" },
      { status: "blocked", content: "Compile with w64devkit gcc" },
    ]
    const multiline = `~todowrite [\n  {"status": "pending", "content": "Write pi.c"},\n  {\n    "status": "blocked",\n    "content": "Compile with w64devkit gcc"\n  }\n]~`
    expect(native(multiline)).toEqual({ name: "todowrite", input: { todos } })
    expect(call(`~todowrite {\n "a": [1, 2]\n}~`).args).toEqual([`{\n "a": [1, 2]\n}`])
    const [open] = VisceralScan.calls("~todowrite [\n  {\"status\": \"pending\"\n\nAnd then prose.", arity)
    expect(open?.problem).toBe("Nothing ran: a bracket in it was never closed")
    expect(VisceralScan.calls("~glob src/{a,b}/*.ts~", Visceral.arityOf([...tools, ...VisceralTools.definitions([{ name: "glob", description: "Find.", inputSchema: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] } }], [])]))[0]?.args).toEqual(["src/{a,b}/*.ts"])
  })

  test("a call missing its file path is answered with what it needs and how to write it, never shown as text", () => {
    const usage = "~~read <filePath> [offset=<integer>] [limit=<number>]~~"
    for (const written of ["Let me look. ~read ~ then", "Let me look. ~read~ then", "Let me look. ~read ~"]) {
      expect(VisceralScan.visibleText(written, arity), written).not.toContain("~read")
      const [refused] = VisceralScan.calls(written, arity)
      expect(Effect.runSync(Visceral.run(tools, refused!, host)), written).toContain(
        `read needs an argument, and none was written; write it as ${usage}`,
      )
    }
    const report = "1. The argument-less `~read ~` came back with an error, and `~read` alone too."
    expect(VisceralScan.calls(report, arity)).toEqual([])
    expect(VisceralScan.visibleText(report, arity)).toBe(report)
    expect(VisceralScan.calls("Reading `~read notes.md~` now", arity)).toEqual([])
    const [unnamed] = VisceralScan.calls("~read offset=10~", arity)
    expect(Effect.runSync(Visceral.run(tools, unnamed!, host))).toContain(`missing filePath; write it as ${usage}`)
  })

  test("a bracketed call the harness cannot read is answered with why, never dropped in silence", () => {
    const [unclosed] = VisceralScan.calls("~shell(\nls -la\n", arity)
    expect(unclosed).toMatchObject({ name: "shell", args: [], problem: "Nothing ran: the call was never closed; end it with )~" })
    expect(VisceralTools.native(tools, unclosed!)).toEqual({ problem: "Nothing ran: the call was never closed; end it with )~" })
    const ran = Effect.runSync(Visceral.run(tools, unclosed!, host))
    expect(ran).toContain("the call was never closed")
    const [tooLong] = VisceralScan.calls(`~shell(${"x".repeat(VisceralScan.MAX_ENCLOSED_CHARS)}`, arity)
    expect(tooLong?.problem).toContain("put long text in a file")
  })

  test("a wrong call is not sent to the tool; it fails with the reason", () => {
    expect(native("~edit a.ts `old` replaceAll=true~")).toEqual({ problem: "missing newString" })
    expect(native("~read a.ts limit=many~")).toEqual({ problem: "limit must be a number, not `many`" })
  })

  test("free text fills the one required text argument whole, as written", () => {
    const exitTool = {
      name: "exit",
      description: "Finish.",
      inputSchema: { type: "object", properties: { result: { type: "string" } }, required: ["result"] },
    }
    const search = {
      name: "websearch",
      description: "Search.",
      inputSchema: { type: "object", properties: { query: { type: "string" }, limit: { type: "integer" } }, required: ["query"] },
    }
    const more = VisceralTools.definitions([exitTool, search], [])
    const mapped = (written: string) => VisceralTools.native(more, VisceralScan.calls(written, Visceral.arityOf(more))[0]!)
    expect(mapped("~exit Done. Tests pass: `python t.py` printed ok.~")).toEqual({
      name: "exit",
      input: { result: "Done. Tests pass: `python t.py` printed ok." },
    })
    expect(mapped("~websearch rust async traits limit=3~")).toEqual({
      name: "websearch",
      input: { limit: 3, query: "rust async traits" },
    })
    expect(native("~edit a.ts one two three four~")).toEqual({
      problem:
        "too many arguments; it takes filePath, oldString, newString, replaceAll. Text with spaces, quotes or backticks goes in a fenced block that starts on the next line and closes on a line of its own, with more backticks than the text holds",
    })
  })

  test("a fence closes only on a line of its own, so text that mentions ``` inside a line stays whole", () => {
    const body = '{"messages":[{"role":"user","content":"~read~ Output:\\n```\\n1 legal document review\\n```"}]}'
    const written = VisceralScan.calls("~todowrite\n```json\n" + `[${JSON.stringify(body)}]` + "\n```~", arity)
    expect(written).toHaveLength(1)
    expect(JSON.parse(written[0]!.args[0]!)).toEqual([body])
    expect(VisceralScan.calls("~todowrite\n```\n```~", arity)[0]?.args).toEqual([""])
  })

  test("a lone JSON argument written inline with spaces inside stays one value", () => {
    const todos = [
      { content: "Write three blurbs into scratch/blurbs.md", status: "pending" },
      { content: "Run quote.mjs once per tier", status: "pending" },
    ]
    expect(native(`~todowrite ${JSON.stringify(todos)}~`)).toEqual({ name: "todowrite", input: { todos } })
    const dispatcher = {
      name: "tool_call",
      description: "Call a deferred tool.",
      inputSchema: { type: "object", properties: { name: { type: "string" }, input: { type: "object" } }, required: ["name", "input"] },
    }
    const withDispatcher = VisceralTools.definitions([dispatcher], [])
    const dispatched = (written: string) =>
      VisceralTools.native(withDispatcher, VisceralScan.calls(written, Visceral.arityOf(withDispatcher))[0]!)
    expect(dispatched('~tool_call session {"op":"schema","kind":"plan step"}~')).toEqual({
      name: "tool_call",
      input: { name: "session", input: { op: "schema", kind: "plan step" } },
    })
    expect(native("~todowrite [not json at all]~")).toEqual({
      problem: "todos must be JSON, best in a ```json fenced block on the next line",
    })
  })

  test("a call whose backtick quote was never closed still runs, and is never shown to the user as a reply", () => {
    const dispatcher = {
      name: "tool_call",
      description: "Call a deferred tool.",
      inputSchema: { type: "object", properties: { name: { type: "string" }, input: { type: "object" } }, required: ["name", "input"] },
    }
    const withDispatcher = VisceralTools.definitions([dispatcher], [])
    const dispatcherArity = Visceral.arityOf(withDispatcher)
    const dispatched = (text: string) => VisceralTools.native(withDispatcher, VisceralScan.calls(text, dispatcherArity)[0]!)
    const intended = { name: "tool_call", input: { name: "computer", input: { action: "type_submit", text: "news.google.com" } } }
    const written = '\n\n~tool_call computer `{"action":"type_submit","text":"news.google.com"}~'
    for (const text of [written, written + "\n", written + "\n\nThen I read it."]) {
      const found = VisceralScan.calls(text, dispatcherArity)
      expect(found.map((one) => VisceralTools.native(withDispatcher, one))).toEqual([intended])
      expect(VisceralScan.visibleText(text, dispatcherArity)).not.toContain("~tool_call")
      const streamed = VisceralScan.scanner(dispatcherArity)
      const chunks = [...text].flatMap((char) => streamed.feed(char).call ?? [])
      const ended = streamed.end().call
      expect([...chunks, ...(ended === undefined ? [] : [ended])].map((one) => VisceralTools.native(withDispatcher, one))).toEqual([intended])
    }
    expect(native("~shell `ls -la~")).toMatchObject({ name: "bash", input: { command: "ls -la" } })
    expect(native("~shell `cd ~\nls`~")).toMatchObject({ name: "bash", input: { command: "cd ~\nls" } })
    const [unclosed] = VisceralScan.calls("~edit a.ts `old~", arity)
    expect(unclosed?.name).toBe("edit")
    expect(VisceralTools.native(tools, unclosed!)).toHaveProperty("problem")
    expect(VisceralScan.visibleText("~edit a.ts `old~", arity)).toBe("")
    expect(dispatched('~tool_call computer `{"action":"key"}')).toEqual({
      name: "tool_call",
      input: { name: "computer", input: { action: "key" } },
    })
    expect(native("~shell 'ls -la~")).toMatchObject({ name: "bash", input: { command: "'ls -la'" } })
    const [ambiguous] = VisceralScan.calls("~shell `ls -la~\n\nThat was it.", arity)
    expect(ambiguous?.problem).toContain("never closed")
    expect(VisceralScan.visibleText("~shell `ls -la~\n\nThat was it.", arity)).toBe("")
  })

  test("a closing mark after blank lines still closes the call, and prose after a blank line refuses it as broken", () => {
    expect(native("Re-running.\n\n~shell cd C:/x && node a.mjs\n\n~")).toMatchObject({
      name: "bash",
      input: { command: "cd C:/x && node a.mjs" },
    })
    expect(VisceralScan.calls("~shell ls\n\nThat was the plan.\n", arity)).toMatchObject([
      { name: "shell", args: [], problem: expect.stringMatching(/^Nothing ran: the call ran onto a new line/) },
    ])
  })

  test("an escaped double quote inside a double-quoted command does not end it, so the call runs", () => {
    const command = `node -e "require('fs').writeFileSync('a.mjs','import x from \\"node:fs\\";\\nconsole.log(\\"ok\\");')"`
    expect(native(`Writing it.\n\n~shell(${command})~\n\n`)).toMatchObject({ name: "bash", input: { command } })
  })

  test("command-line habits land where they were meant: --flags name arguments, a quoted pattern is never merged", () => {
    const grep = {
      name: "grep",
      description: "Search file contents.",
      inputSchema: {
        type: "object",
        properties: { pattern: { type: "string" }, path: { type: "string" }, include: { type: "string" } },
        required: ["pattern"],
      },
    }
    const more = VisceralTools.definitions([grep, edit], [])
    const mapped = (written: string) => VisceralTools.native(more, VisceralScan.calls(written, Visceral.arityOf(more))[0]!)
    expect(mapped("~grep `combine_vars` /app/test --include *.py~")).toEqual({
      name: "grep",
      input: { pattern: "combine_vars", path: "/app/test", include: "*.py" },
    })
    expect(mapped("~grep `a b` src --include=*.ts~")).toEqual({ name: "grep", input: { pattern: "a b", path: "src", include: "*.ts" } })
    expect(mapped("~grep needle in a haystack~")).toEqual({ name: "grep", input: { pattern: "needle in a haystack" } })
    expect(mapped("~edit a.ts `old` `new` --replace-all~")).toEqual({
      name: "edit",
      input: { filePath: "a.ts", oldString: "old", newString: "new", replaceAll: true },
    })
    expect(mapped("~grep `x` --include~")).toEqual({ problem: "--include needs a value" })
  })

  test("a tool made of ops takes the op first, then that op's arguments, and lists every op", () => {
    const op = (name: string, properties: Record<string, unknown>, required: string[]) => ({
      type: "object",
      properties: { op: { type: "string", enum: [name] }, ...properties },
      required: ["op", ...required],
    })
    const colleague = {
      name: "colleague",
      description: "Other agents on this instance. Second sentence.",
      inputSchema: {
        anyOf: [
          op("list", {}, []),
          { $ref: "#/$defs/Ask" },
          op("hire", { title: { type: "string" }, brief: { type: "string" }, model: { type: "string" } }, ["title", "brief"]),
        ],
        $defs: { Ask: op("ask", { colleague: { type: "string" }, message: { type: "string" } }, ["colleague", "message"]) },
      },
    }
    const more = VisceralTools.definitions([colleague], [])
    const mapped = (written: string) => VisceralTools.native(more, VisceralScan.calls(written, Visceral.arityOf(more))[0]!)
    expect(VisceralTools.promptSection(more)).toContain(
      "~colleague <op> …~ Other agents on this instance. Ops: list | ask <colleague> <message> | hire <title> <brief> [model=]",
    )
    expect(mapped("~colleague list~")).toEqual({ name: "colleague", input: { op: "list" } })
    expect(mapped("~colleague ask Nova `Is the build green?`~")).toEqual({
      name: "colleague",
      input: { op: "ask", colleague: "Nova", message: "Is the build green?" },
    })
    expect(mapped("~colleague op=hire Tester `Write the tests.` model=qwen~")).toEqual({
      name: "colleague",
      input: { op: "hire", title: "Tester", brief: "Write the tests.", model: "qwen" },
    })
    expect(mapped("~colleague fire Bob~")).toEqual({ problem: "start with the op, one of: list, ask, hire" })
    const asked = { op: "ask", colleague: "Nova", message: "Is the build\ngreen?" }
    const written = VisceralTools.writtenCall(more[0]!, asked)!
    expect(mapped(written)).toEqual({ name: "colleague", input: asked })
  })

  test("an answer with escaped backticks inside its backticks stays one answer", () => {
    const exitTool = {
      name: "exit",
      description: "Finish.",
      inputSchema: { type: "object", properties: { result: { type: "string" } }, required: ["result"] },
    }
    const more = VisceralTools.definitions([exitTool], [])
    const mapped = (written: string) => VisceralTools.native(more, VisceralScan.calls(written, Visceral.arityOf(more))[0]!)
    expect(mapped("~exit `Fixed \\`_parse_content\\` splitting on \\` salt=\\` markers.`~")).toEqual({
      name: "exit",
      input: { result: "Fixed `_parse_content` splitting on ` salt=` markers." },
    })
    expect(mapped("~exit `Done` and verified.~")).toEqual({ name: "exit", input: { result: "`Done` and verified." } })
    expect(mapped("~exit `Ends in a path C:\\dir\\`~")).toEqual({ name: "exit", input: { result: "Ends in a path C:\\dir\\" } })
  })

  test("a background job is checked, awaited and stopped through the shell visceral", () => {
    expect(native("~shell job_23bf7b05~")).toEqual({ name: "bash", input: { job: "job_23bf7b05", action: "status" } })
    expect(native(VisceralTools.jobCall("job_23bf7b05", "wait"))).toEqual({ name: "bash", input: { job: "job_23bf7b05", action: "wait" } })
    expect(native("~shell `job_23bf7b05 stop`~")).toEqual({ name: "bash", input: { job: "job_23bf7b05", action: "stop" } })
    expect(native("~shell `echo job_1 wait`~")).toMatchObject({ name: "bash", input: { command: "echo job_1 wait" } })
  })

  test("a name without its required arguments is refused with what it needs, never run", () => {
    for (const mention of ["Let me confirm how ~shell~ works.", "I will ~read~ it.", "then ~edit a.ts `old`~ later"]) {
      const [refused, ...rest] = VisceralScan.calls(mention, arity)
      expect(rest).toEqual([])
      expect(refused?.problem, mention).toMatch(/^Nothing ran: \w+ needs (an argument|\d arguments), and (none was|only \d+ (was|were)) written$/)
      expect(VisceralTools.native(tools, refused!), mention).toEqual({ problem: refused!.problem! })
    }
    expect(call("~shell `ls`~").name).toBe("shell")
  })

  test("its output comes back as the visceral's outcome, fenced so backticks inside stay inert", () => {
    expect(VisceralTools.outcomeOf("read", "a ``` b", false, "call-3")).toBe("~read~ Output:\n````\na ``` b\n````")
    expect(canonical(VisceralTools.outcomeOf("edit", "no match", true, "call-1"))).toBe("~edit~ Failed: no match")
    expect(canonical(VisceralTools.outcomeOf("write", "", false, "call-2"))).toBe("~write~ Success.")
  })

  test("a call echoed back from its input reads as the same call", () => {
    const input = { filePath: "a b.py", oldString: "x = 1\ny = 2", newString: "x = 3" }
    expect(native(VisceralTools.callText("edit", input))).toEqual({ name: "edit", input })
    expect(native(VisceralTools.callText("shell", { command: "ls -la", timeout: 3000 }))).toEqual({
      name: "bash",
      input: { command: "ls -la", timeout: 3000 },
    })
  })

  test("an optional argument copied with its listing brackets still counts", () => {
    expect(native("~read a.py [limit=20]~")).toEqual({ name: "read", input: { filePath: "a.py", limit: 20 } })
  })

  test("the section shows a whole turn: a thought, then a reply that ends with the visceral", () => {
    const prompt = VisceralTools.promptSection(tools)!
    expect(prompt).toContain("A reply that does not end with a visceral ends your turn")
    expect(prompt).toMatch(/Example turn\. Thinking: .+ Reply: .+ ~read lib\/vars\.py~$/m)
  })

  test("a named value in backticks keeps its spaces", () => {
    expect(native("~read a.py limit=`20`~")).toEqual({ name: "read", input: { filePath: "a.py", limit: 20 } })
    expect(native("~shell `a=b c`~")).toEqual({ name: "bash", input: { command: "a=b c", timeout: VisceralTools.SHELL_SOFT_DEADLINE_MS } })
  })

  test("a native call the model writes out of habit becomes the same visceral", () => {
    const byTool = (name: string) => tools.find((tool) => tool.tool === name)!
    const qwen = "\n<function=read>\n<parameter=offset>\n40\n</parameter>\n<parameter=filePath>\n/app/lib/vars.py\n</parameter>\n</function>\n"
    expect(VisceralTools.transcribe(tools, qwen)).toBe("~read /app/lib/vars.py offset=40~")
    expect(native(VisceralTools.transcribe(tools, qwen)!)).toEqual({ name: "read", input: { filePath: "/app/lib/vars.py", offset: 40 } })
    const json = '{"name": "bash", "arguments": {"command": "grep -n `x` a.py | head", "description": "look"}}'
    expect(native(VisceralTools.transcribe(tools, json)!)).toEqual({
      name: "bash",
      input: { command: "grep -n `x` a.py | head", timeout: VisceralTools.SHELL_SOFT_DEADLINE_MS },
    })
    const change = { filePath: "my a.py", oldString: "x = `1`", newString: "x = 2\ny = 3" }
    expect(native(VisceralTools.writtenCall(byTool("edit"), change)!)).toEqual({ name: "edit", input: change })
    expect(VisceralTools.transcribe(tools, '{"name": "nosuch", "arguments": {}}')).toBeUndefined()
    expect(VisceralTools.writtenCall(byTool("edit"), { filePath: "a.py" })).toBeUndefined()
  })

  test("a background command's end is a short ~system~ note with exit code and the end of its output", () => {
    const note = VisceralTools.endedNote({ id: "job_1", pid: 42, exit: 0, interrupted: false, elapsedMs: 12_400, output: `${"x".repeat(900)} done` })
    expect(note.startsWith("~system `job job_1 (pid 42) ended with exit code 0 after 12 s; output ends: …")).toBe(true)
    expect(note.endsWith("done`~")).toBe(true)
    expect(note.length).toBeLessThanOrEqual(400)
  })
})
