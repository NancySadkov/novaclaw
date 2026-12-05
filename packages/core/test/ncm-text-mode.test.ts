import { describe, expect, test } from "bun:test"
import { expand, type Options } from "../src/ncm"

const text = async (source: string, options: Options = {}) => {
  const result = await expand(source, { text: true, ...options })
  if (!result.ok) throw new Error(`${result.error.message} at ${result.error.file}:${result.error.row}:${result.error.col}`)
  return result.text
}

const prose =
  "It's 10:00 - ask OPERATOR_NAME before deleting. Don't touch #<OPERATOR_NAME>'s \"notes\" at https://example.com/a//b, 50% done, C# rocks, #tag stays."

describe("ncm text mode: prose survives untouched", () => {
  test("quotes, apostrophes, comment markers and stray mchars are ordinary text", async () => {
    expect(await text(`#OPERATOR_NAME Ann\n${prose}\n`)).toBe(
      "It's 10:00 - ask Ann before deleting. Don't touch Ann's \"notes\" at https://example.com/a//b, 50% done, C# rocks, #tag stays.\n",
    )
  })

  test("the same prose with nothing defined comes back byte for byte apart from #<NAME>", async () => {
    expect(await text(prose)).toBe(prose)
  })

  test("macros expand between quotes and after an apostrophe", async () => {
    expect(await text(`#WHO Bo\n"WHO" 'WHO' it's WHO's "#<WHO>"\n`)).toBe(`"Bo" 'Bo' it's Bo's "Bo"\n`)
  })

  test("// and /* */ are plain text and never stripped", async () => {
    expect(await text("see /* not a comment */ and // nor this\nsrc/**/*.ts\n")).toBe(
      "see /* not a comment */ and // nor this\nsrc/**/*.ts\n",
    )
  })

  test("Markdown headings, ## and #123 at line start stay literal", async () => {
    expect(await text("# Heading\n## Sub heading\n#123 items\n#\n")).toBe("# Heading\n## Sub heading\n#123 items\n#\n")
  })

  test("a mid-line mchar outside the special forms is literal, and so is the hashtag word after it", async () => {
    expect(await text("#X 1\n#tag 2\nuse #X or C# or #tag, X tag\n")).toBe("use #X or C# or #tag, 1 2\n")
  })

  test("output never gains #line markers, even when asked", async () => {
    expect(await text("#BODY {\na\nb\n}\nBODY\n", { lineNumbers: true })).toBe("a\nb\n")
  })
})

describe("ncm text mode: directives only at line start", () => {
  test("a definition line is removed with its newline, indented or not", async () => {
    expect(await text("first\n#A one\n   #B two\nA B\nlast\n")).toBe("first\none two\nlast\n")
  })

  test("CRLF definition lines vanish along with their line ending", async () => {
    expect(await text("#A one\r\nA\r\n")).toBe("one\r\n")
  })

  test("a definition body drops trailing blanks", async () => {
    expect(await text("#A one   \n[A]\n")).toBe("[one]\n")
  })

  test("a braced multi-line body expands without stray blank lines", async () => {
    expect(await text("#GREETING {\nHello\nWorld\n}\nGREETING\nnext\n")).toBe("Hello\nWorld\nnext\n")
  })

  test("#if / #elif / #else / #endif leave no blank lines", async () => {
    const source = "#LEVEL 2\nstart\n#if LEVEL == 1\none\n#elif LEVEL == 2\ntwo\n#else\nother\n#endif\nend\n"
    expect(await text(source)).toBe("start\ntwo\nend\n")
  })

  test("nested conditionals pick the right branches", async () => {
    const source = "#if 0\nA\n#if 1\nB\n#endif\n#else\nC\n  #if 1\nD\n  #endif\n#endif\nend"
    expect(await text(source)).toBe("C\nD\nend")
  })

  test("a mid-line #if is literal text, not a directive", async () => {
    expect(await text("value #if 1 stays\n")).toBe("value #if 1 stays\n")
  })

  test("#else without #if is an error", async () => {
    const result = await expand("#else\nx\n", { text: true })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.message).toBe("Unexpected `#else`")
  })

  test("#undef removes a macro and its line", async () => {
    expect(await text("#A one\nA\n#undef A\nA\n")).toBe("one\nA\n")
  })

  test("scopes shadow new names and drop them at the end", async () => {
    expect(await text("#X 1\n#{\n#Y 2\nX Y\n}\nX Y\n")).toBe("1 2\n1 Y\n")
  })

  test("function macros with defaults; a bare name without parentheses stays a word", async () => {
    expect(await text("#greet(Name=World) hello, Name!\ngreet() / greet(Bob) / the greet word\n")).toBe(
      "hello, World! / hello, Bob! / the greet word\n",
    )
  })

  test("variadic macros and the _n count", async () => {
    expect(await text("#list([items]) items_n: items\nlist(a, b, c)\n")).toBe("3: a, b, c\n")
  })
})

describe("ncm text mode: mid-line forms", () => {
  test("#[expr] evaluates without copying its whitespace", async () => {
    expect(await text("#N 6\nhalf of N is #[N / 2], shifted #[1 << 4], logic #[N > 3 && N < 9].\n")).toBe(
      "half of 6 is 3, shifted 16, logic 1.\n",
    )
  })

  test("#(\"fmt\" ...) formats", async () => {
    expect(await text('row #("%-6s=%05d" "var1" 123) done\n')).toBe("row var1  =00123 done\n")
  })

  test("#<NAME=value> assigns, #<NAME> reads, an unknown #<NAME> stays literal", async () => {
    expect(await text("#<count=1>#<count=#[count+1]>the value is #<count>, #<missing> stays\n")).toBe(
      "the value is 2, #<missing> stays\n",
    )
  })

  test("## before a special form escapes it", async () => {
    expect(await text("#X 5\nwrite ##<X> or ##[1+1] to get X\n")).toBe("write #<X> or #[1+1] to get 5\n")
  })

  test("#:{...} is verbatim", async () => {
    expect(await text("#X 5\nkeep #:{X #<X> #[1]} but X\n")).toBe("keep X #<X> #[1] but 5\n")
  })

  test("a function-like counter keeps state across calls", async () => {
    expect(await text("#count 0\n#next() {#<count>#<count=#[count+1]>}\nnext() next() next()\n")).toBe("0 1 2\n")
  })
})

describe("ncm options", () => {
  test("predefined macros are expanded; a literal answers only to #<NAME>, verbatim and never rescanned", async () => {
    const options: Options = {
      macros: { WHO: "Bo #[1+1]", INNER: "WHO" },
      literals: { RAW: "#<WHO> WHO #[1+1] #X 9" },
    }
    expect(await text("WHO / INNER / RAW / #<RAW>\n", options)).toBe("Bo 2 / Bo 2 / RAW / #<WHO> WHO #[1+1] #X 9\n")
  })

  test("a literal is read by #if and #[...] as its number, or as set (1) / empty (0)", async () => {
    const options: Options = { definitions: false, literals: { YEAR: "1985", SAME: "1985", CITY: "Amsterdam", NONE: "" } }
    expect(await text("#[2027 - YEAR] #[2027 - SAME] #<CITY>\n", options)).toBe("42 42 Amsterdam\n")
    expect(await text("#if CITY\nset\n#endif\n#if NONE\nempty\n#else\nnone\n#endif\n#if YEAR > 1980\nlate\n#endif\n", options)).toBe(
      "set\nnone\nlate\n",
    )
    expect(await text("#<YEAR=2000>#[YEAR + 1]\n", options)).toBe("2001\n")
  })

  test("literals stay verbatim in default (C) mode too", async () => {
    const result = await expand("#X 1\nX LIT\n", { literals: { LIT: "X \"#<X>\" // not a comment" } })
    expect(result).toEqual({ ok: true, text: " \n1 X \"#<X>\" // not a comment\n" })
  })

  test("a plain string command result is macro-expanded for #(...) but not for #:(...)", async () => {
    const seen: string[] = []
    const options: Options = {
      command: (content) => {
        seen.push(content)
        return "X and #<X>"
      },
    }
    expect(await text("#X 7\na #(first X) b #:(second) c\n", options)).toBe("a 7 and 7 b X and #<X> c\n")
    expect(seen).toEqual(["first X", "second"])
  })

  test("a { verbatim } command result is never rescanned and cannot define macros", async () => {
    const options: Options = { command: async () => ({ verbatim: "#X hacked\nX #<X> #[1+1] #(rm -rf /)" }) }
    expect(await text("#X safe\n#(ls)\n#:(ls)\nX\n", options)).toBe(
      "#X hacked\nX #<X> #[1+1] #(rm -rf /)\n#X hacked\nX #<X> #[1+1] #(rm -rf /)\nsafe\n",
    )
  })

  test("async commands run once each, in order", async () => {
    const calls: string[] = []
    const command = async (content: string) => {
      calls.push(content)
      await Bun.sleep(1)
      return `<${content}>`
    }
    expect(await text("#(a) #(b) #(a)\n", { command })).toBe("<a> <b> <a>\n")
    expect(calls).toEqual(["a", "b", "a"])
  })

  test("a failing command becomes a Failure", async () => {
    const result = await expand("x #(boom)\n", {
      text: true,
      command: async () => {
        throw new Error("exit 1")
      },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.message).toBe("command failed: exit 1")
  })

  test("without a command hook #(...) expands to nothing", async () => {
    expect(await text("a #(ls) b\n")).toBe("a  b\n")
  })

  test("includes go through the files callbacks and vanish as lines", async () => {
    const store: Record<string, string> = { "part.md": "included NAME\n", "raw.md": "raw NAME #<NAME>\n" }
    const files = { exists: (file: string) => file in store, read: (file: string) => store[file] }
    expect(await text("#NAME Bo\nbefore\n#:\"part.md\"\n#:'raw.md'\nafter\n", { files })).toBe(
      "before\nincluded Bo\nraw NAME #<NAME>\nafter\n",
    )
  })

  test("an include without files is an error", async () => {
    const result = await expand('#:"part.md"\n', { text: true })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.message).toBe("Couldn't read `part.md`")
  })

  test("a custom mchar", async () => {
    expect(await text("@X 1\n# keep @<X> #<X> #X X\n", { mchar: "@" })).toBe("# keep 1 #<1> #1 1\n")
  })
})

describe("ncm never throws and never hangs", () => {
  test("runaway recursion fails instead of hanging", async () => {
    for (const source of ["#A A\nA\n", "#f(x) f(x)\nf(1)\n", "#A B\n#B A\nA\n"]) {
      for (const textMode of [false, true]) {
        const result = await expand(source, { text: textMode })
        expect(result.ok).toBe(false)
      }
    }
  })

  test("the step budget stops long expansions", async () => {
    const result = await expand("#f(n) #if n>0 f(#[n-1]) #endif\nf(500)\n", { maxSteps: 50 })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.message).toBe("expansion budget of 50 steps exhausted")
  })

  test("errors carry the C message and position", async () => {
    const result = await expand("line one\n#sq(x) ((x)*(x))\nsq(1, 2)\n", {}, "file.txt")
    expect(result).toEqual({
      ok: false,
      error: { message: "Too many arguments to macro `sq`", file: "file.txt", row: 3, col: 8 },
    })
  })

  test("random garbage always returns a Result", async () => {
    let state = 12345
    const random = () => {
      state = (state * 1103515245 + 12345) & 0x7fffffff
      return state / 0x7fffffff
    }
    const alphabet = "#@<>[](){}\"'`\\/*,=:;+-!&|^~%?_ \n\tAXfx019"
    for (let round = 0; round < 300; round++) {
      let source = ""
      const length = Math.floor(random() * 80)
      for (let i = 0; i < length; i++) source += alphabet[Math.floor(random() * alphabet.length)]
      for (const textMode of [false, true]) {
        const result = await expand(source, { text: textMode, maxSteps: 2000 })
        expect(typeof result.ok).toBe("boolean")
      }
    }
  })
})
