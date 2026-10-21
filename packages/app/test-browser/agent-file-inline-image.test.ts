import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import type { FileContent } from "@novaclaw/sdk/v2"
import { parseWithFileRenderer } from "@novaclaw/ui/context/marked"
import { getCachedMarkdown, preloadMarkdown, sanitizeMarkdown } from "@novaclaw/session-ui/markdown-cache"
import { project } from "@novaclaw/session-ui/markdown-stream"
import { INLINE_MEDIA_LIMIT_CHARS } from "@novaclaw/session-ui/pierre/media"
import { agentFileResolver, forgetAgentFileImages } from "@/apps/agent-file-link"
import { setInstanceBase, setInstanceFileReader, setInstanceMediaNote } from "@/apps/instance-origin"


const PNG = "iVBORw0KGgoAAAANSUhEUg=="
const NOTE = "Image preview unavailable."

let reads: string[] = []

function serve(content: string, mimeType = "image/png") {
  reads = []
  setInstanceFileReader(async (directory, name): Promise<FileContent> => {
    reads.push(`${directory}/${name}`)
    return { type: "binary", content, encoding: "base64", mimeType }
  })
}

const render = async (markdown: string): Promise<HTMLElement> => {
  const host = document.createElement("div")
  host.innerHTML = await parseWithFileRenderer(markdown, agentFileResolver)
  return host
}

const sanitized = async (markdown: string): Promise<HTMLElement> => {
  const host = document.createElement("div")
  host.innerHTML = sanitizeMarkdown(await parseWithFileRenderer(markdown, agentFileResolver))
  return host
}

const attributeValues = (host: HTMLElement): string[] =>
  [...host.querySelectorAll("*")].flatMap((element) => [...element.attributes].map((item) => item.value))

const one = <T extends Element>(host: HTMLElement, selector: string): T => {
  const found = host.querySelector<T>(selector)
  if (!found) throw new Error(`no ${selector} in: ${host.innerHTML}`)
  return found
}

beforeEach(() => {
  forgetAgentFileImages()
  setInstanceBase("http://spark-0693.local:4096")
  setInstanceMediaNote(NOTE)
  serve(PNG)
})

afterEach(() => {
  forgetAgentFileImages()
  setInstanceBase("")
  setInstanceFileReader(undefined)
  setInstanceMediaNote("")
})

describe("a colleague's image reaches the chat without a credential in any URL", () => {
  test("🔴 the src is a data: URL, and NO instance route survives anywhere in the fragment", async () => {
    const host = await render("![chart](/tmp/chart.png)")

    expect(one<HTMLImageElement>(host, "img").getAttribute("src")).toBe(`data:image/png;base64,${PNG}`)
    for (const value of attributeValues(host)) {
      expect(value).not.toContain("/api/fs/read")
      expect(value).not.toContain("spark-0693.local")
    }
    expect(reads).toEqual(["/tmp/chart.png"])
  })

  test("an svg is inlined the same way, so the common case a colleague draws works", async () => {
    serve(btoa("<svg xmlns='http://www.w3.org/2000/svg'></svg>"), "image/svg+xml")
    const host = await render("![plot](/tmp/plot.svg)")

    expect(one<HTMLImageElement>(host, "img").getAttribute("src")).toStartWith("data:image/svg+xml;base64,")
  })

  test("a web image keeps the author's own src and is never fetched by us", async () => {
    const host = await render("![a](https://e.com/i.png)")

    expect(one<HTMLImageElement>(host, "img").getAttribute("src")).toBe("https://e.com/i.png")
    expect(reads).toEqual([])
  })

  test("a non-image host file is a download anchor that is not fetchable until it is clicked", async () => {
    const host = await render("[report](/tmp/report.pdf)")
    const link = one<HTMLAnchorElement>(host, "a")

    expect(link.getAttribute("href")).toBe("#")
    expect(link.getAttribute("data-agent-file-path")).toBe("/tmp/report.pdf")
    expect(link.getAttribute("download")).toBe("report")
    expect(reads, "a download must not read the bytes through this process").toEqual([])
  })

  test("🔴 a path rooted on another machine is never read", async () => {
    const host = await render("![x](//attacker.example/share/x.png)")

    expect(reads, "the credential-holding client was pointed at a UNC path").toEqual([])
    expect(one<HTMLImageElement>(host, "img").getAttribute("src")).toBe("//attacker.example/share/x.png")

    expect(await agentFileResolver.inline("//attacker.example/share/x.png")).toEqual({
      ok: false,
      reason: "unreadable",
    })
    expect(reads).toEqual([])
  })
})

describe("the sanitizer the product actually runs keeps the inline image", () => {
  test("🔴 data: on an <img src> survives sanitizeMarkdown", async () => {
    const host = await sanitized("![chart](/tmp/chart.png)")

    expect(one<HTMLImageElement>(host, "img").getAttribute("src")).toBe(`data:image/png;base64,${PNG}`)
  })

  test("the sanitizer is really running: a handler is stripped and blob: is refused", () => {
    expect(sanitizeMarkdown('<img src="data:image/png;base64,AAA" onerror="alert(1)">')).not.toContain("onerror")
    expect(sanitizeMarkdown('<img src="blob:http://localhost/9c1-abc" alt="a">')).not.toContain("blob:")
    expect(sanitizeMarkdown('<img src="data:image/png;base64,AAA" alt="a">')).toContain("data:image/png")
  })
})

describe("the rendered image replays from the markdown cache", () => {
  test("🔴 a second mount renders the same picture, with no second read", async () => {
    const source = "![chart](/tmp/chart.png)"
    const parser = { parse: (text: string) => parseWithFileRenderer(text, agentFileResolver) }
    const key = "session-msg-1"
    const blocks = project(undefined, source, false).blocks
    const cacheKey = `${key}:0:${blocks[0]?.mode}`

    await preloadMarkdown(source, key, parser)
    const cached = getCachedMarkdown(cacheKey)
    if (!cached) throw new Error(`nothing cached under ${cacheKey}`)
    expect(reads.length).toBe(1)

    const host = document.createElement("div")
    host.innerHTML = cached.html

    expect(one<HTMLImageElement>(host, "img").getAttribute("src")).toBe(`data:image/png;base64,${PNG}`)
    expect(reads.length, "the replayed HTML needed a fresh read, so it carries something perishable").toBe(1)
    for (const value of attributeValues(host)) expect(value).not.toContain("/api/fs/read")
  })
})

describe("one file is read once, however many times the block is re-parsed", () => {
  test("🔴 N parses of the same image cause exactly one read", async () => {
    const source = "![chart](/tmp/chart.png)"
    await Promise.all([render(source), render(source), render(source)])
    await render(source)

    expect(reads.length).toBe(1)
  })

  test("the counter can move: forgetting the memo makes the next parse read again", async () => {
    const source = "![chart](/tmp/chart.png)"
    await render(source)
    expect(reads.length).toBe(1)

    forgetAgentFileImages()
    await render(source)
    expect(reads.length).toBe(2)
  })

  test("a different file is a different key", async () => {
    await render("![a](/tmp/a.png)")
    await render("![b](/tmp/b.png)")

    expect(reads).toEqual(["/tmp/a.png", "/tmp/b.png"])
  })

  test("the same name in a different directory is a different key", async () => {
    await render("![a](/tmp/one/chart.png)")
    await render("![a](/tmp/two/chart.png)")

    expect(reads).toEqual(["/tmp/one/chart.png", "/tmp/two/chart.png"])
  })
})

describe("an image too large to inline degrades honestly", () => {
  test("🔴 the oversized case renders a named, labelled download link and no image", async () => {
    serve("A".repeat(INLINE_MEDIA_LIMIT_CHARS + 1))
    const host = await render("![chart](/tmp/huge.png)")

    expect(host.querySelector("img"), "a broken image is exactly what must not happen").toBeNull()
    const link = one<HTMLAnchorElement>(host, "a")
    expect(link.getAttribute("data-agent-file-inline")).toBe("oversize")
    expect(link.getAttribute("download")).toBe("huge.png")
    expect(link.getAttribute("href")).toBe("#")
    expect(link.getAttribute("data-agent-file-path")).toBe("/tmp/huge.png")
    expect(link.textContent, "the colleague's own label for the image was dropped").toBe("chart")
    expect(host.textContent, "nothing on screen says why the picture is missing").toContain(NOTE)
  })

  test("the honest degrade survives the sanitizer too", async () => {
    serve("A".repeat(INLINE_MEDIA_LIMIT_CHARS + 1))
    const host = await sanitized("![chart](/tmp/huge.png)")

    expect(one<HTMLAnchorElement>(host, "a").getAttribute("data-agent-file-inline")).toBe("oversize")
    expect(host.textContent).toContain(NOTE)
  })

  test("an unreadable answer degrades the same way, under its own name", async () => {
    setInstanceFileReader(async () => undefined)
    const host = await render("![chart](/tmp/gone.png)")

    expect(one<HTMLAnchorElement>(host, "a").getAttribute("data-agent-file-inline")).toBe("unreadable")
  })

  test("a nameless image falls back to the file's own name as its label", async () => {
    serve("A".repeat(INLINE_MEDIA_LIMIT_CHARS + 1))
    const host = await render("![](/tmp/huge.png)")

    expect(one<HTMLAnchorElement>(host, "a").textContent).toBe("huge.png")
  })

  test("a file just under the limit still inlines", async () => {
    serve("A".repeat(INLINE_MEDIA_LIMIT_CHARS - 100))
    const host = await render("![chart](/tmp/big.png)")

    expect(host.querySelector("a")).toBeNull()
    expect(one<HTMLImageElement>(host, "img").getAttribute("src")).toStartWith("data:image/png;base64,AAAA")
  })
})
