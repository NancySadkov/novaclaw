import { describe, expect, test } from "bun:test"
import { HTML_EMBED_SANDBOX, htmlEmbedForBlock, htmlEmbedLanguage } from "./markdown-html-embed"
import { stream } from "./markdown-stream"

describe("markdown html embed", () => {
  test("keeps the sandbox scripts-only (no allow-same-origin, ever)", () => {
    expect(HTML_EMBED_SANDBOX).toBe("allow-scripts")
  })

  test("matches the html language case-insensitively", () => {
    expect(htmlEmbedLanguage("html")).toBe(true)
    expect(htmlEmbedLanguage("HTML")).toBe(true)
    expect(htmlEmbedLanguage("htm")).toBe(false)
    expect(htmlEmbedLanguage("ts")).toBe(false)
    expect(htmlEmbedLanguage(undefined)).toBe(false)
  })

  test("embeds a completed html code block with the fence body UNALTERED, led by the policy", () => {
    const embed = htmlEmbedForBlock({
      mode: "code",
      language: "html",
      complete: true,
      src: "<h1>hi</h1>\n<script>1</script>",
    })
    expect(embed?.html).toContain("<h1>hi</h1>\n<script>1</script>")
    expect(embed?.html.startsWith('<meta http-equiv="Content-Security-Policy"')).toBe(true)
  })

  test("🔴 the policy closes the NETWORK while leaving the drawing alone", () => {
    const embed = htmlEmbedForBlock({ mode: "code", language: "html", complete: true, src: "<p>x</p>" })
    const body = embed?.html ?? ""
    expect(body).toContain("default-src 'none'")
    expect(body).toContain("script-src 'unsafe-inline'")
    expect(body).toContain("style-src 'unsafe-inline'")
    expect(body).toContain("img-src data: blob:")
  })

  test("no remote origin is allowed anywhere in the policy", () => {
    const embed = htmlEmbedForBlock({ mode: "code", language: "html", complete: true, src: "<p>x</p>" })
    const policy = (embed?.html ?? "").split("\n")[0] ?? ""
    expect(policy).not.toContain("https:")
    expect(policy).not.toContain("http:")
    expect(policy).not.toContain("*")
  })

  test("never embeds unclosed fences, other languages, or non-code blocks", () => {
    expect(htmlEmbedForBlock({ mode: "code", language: "html", complete: false, src: "<h1>hi" })).toBeUndefined()
    expect(htmlEmbedForBlock({ mode: "code", language: "html", src: "<h1>hi" })).toBeUndefined()
    expect(htmlEmbedForBlock({ mode: "code", language: "ts", complete: true, src: "const x = 1" })).toBeUndefined()
    expect(htmlEmbedForBlock({ mode: "full", language: "html", complete: true, src: "<h1>hi</h1>" })).toBeUndefined()
  })

  test("streamed html fences only become embeddable once the fence closes", () => {
    const open = stream("```html\n<div>partial", true).at(-1)!
    expect(open.mode).toBe("code")
    expect(htmlEmbedForBlock(open)).toBeUndefined()

    const closed = stream("```html\n<div>done</div>\n```", true).at(-1)!
    expect(htmlEmbedForBlock(closed)?.html).toContain("<div>done</div>")
  })

  test("static html fences embed immediately with the fence body extracted", () => {
    const block = stream('```html\n<canvas id="c"></canvas>\n```', false).at(-1)!
    expect(htmlEmbedForBlock(block)?.html).toContain('<canvas id="c"></canvas>')
  })
})
