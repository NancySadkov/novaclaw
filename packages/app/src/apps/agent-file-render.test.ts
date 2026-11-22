import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"


const read = (...segments: string[]): string => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const raw = readFileSync(path.join(here, "..", "..", "..", ...segments), "utf8")
  return raw.replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, "").replace(/(^|[^:])\/\/.*$/gm, "$1")
}

const IMAGE_RENDERER = "image(token: Tokens.Image"

describe("a colleague's file reaches the chat", () => {
  test("1. the app hands the renderer a resolver", () => {
    const source = read("app", "src", "app.tsx")
    expect(source).toMatch(/<MarkedProvider\s+resolveFile=\{agentFileResolver\}/)
  })

  test("2. the link renderer asks it, and marks the result as a download", () => {
    const source = read("ui", "src", "context", "marked.tsx")
    const link = source.slice(source.indexOf("link({ href"), source.indexOf(IMAGE_RENDERER))
    expect(link).toMatch(/resolveFile\?\.target\(href\)/)
    expect(link).toMatch(/(flagAttr|attr)\("download",/)
  })

  test("3. the image renderer inlines a host image from the PRE-PASS, never from a url", () => {
    const source = read("ui", "src", "context", "marked.tsx")
    const image = source.slice(source.indexOf(IMAGE_RENDERER))
    expect(image).toMatch(/resolveFile\?\.target\(href\)/)
    expect(image).toMatch(/attr\("src", inlined\.src\)/)
    expect(image.slice(0, image.indexOf("const anchor ="))).not.toContain('attr("src", local.url)')
  })

  test("🔴 a REMOTE image is left alone — no egress the user did not ask for", () => {
    const source = read("ui", "src", "context", "marked.tsx")
    const image = source.slice(source.indexOf(IMAGE_RENDERER))
    expect(image).toMatch(/if \(!local\?\.image\)\s*\n?\s*return `<img\$\{attr\("src", href\)\}/)
  })

  test("the model's path is escaped before it becomes an attribute", () => {
    const source = read("ui", "src", "context", "marked.tsx")
    expect(source).toContain("escapeAttribute")
  })
})

describe("the file URL matches the endpoint it calls", () => {
  test("the route and its location parameter are the ones the protocol declares", () => {
    const fs = read("protocol", "src", "groups", "fs.ts")
    expect(fs).toContain('"/api/fs/read/*"')
    expect(fs).toContain("LocationQuery")

    const location = read("protocol", "src", "groups", "location.ts")
    expect(location).toMatch(/style:\s*"deepObject"/)
    expect(location).toMatch(/directory:\s*Schema\.optional/)

    const client = read("app", "src", "apps", "agent-file-link.ts")
    expect(client).toContain("/api/fs/read/")
    expect(client).toContain("location%5Bdirectory%5D=")
    expect(client).not.toMatch(/\?directory=/)
  })
})

test("the image renderer does not defer loading", () => {
  const source = read("ui", "src", "context", "marked.tsx")
  const image = source.slice(source.indexOf(IMAGE_RENDERER))
  expect(image).not.toContain('loading="lazy"')
})

test("there is exactly one parser, and the file renderer is on it", () => {
  const source = read("ui", "src", "context", "marked.tsx")
  expect(source).not.toContain("nativeParser")
  expect(source.match(/marked\.use\(|new Marked\(/g)?.length).toBe(2)
})

describe("a colleague's file is SAVED by a click, not by an href", () => {
  test("the renderer emits no instance URL — the anchor's own href is inert", () => {
    const source = read("ui", "src", "context", "marked.tsx")
    expect(source).not.toContain("local.url")
    expect(source.match(/class="agent-file-link"/g)?.length).toBe(2)
    expect(source.match(/class="agent-file-link agent-file-save"/g)?.length).toBe(1)
    expect(source.match(/<a href="#"/g)?.length).toBe(3)
    expect(source).toContain("AGENT_FILE_PATH_ATTRIBUTE")
  })

  test("the markdown component installs the delegated handler", () => {
    const source = read("session-ui", "src", "components", "markdown.tsx")
    expect(source).toContain("if (handleAgentFileClick(event, getFileResolver)) return")
    expect(source).toMatch(/root\.addEventListener\("click"/)
    expect(source).toContain("() => marked.resolveFile()")
  })

  test("the app answers that click by minting a ticket, never by pasting a credential", () => {
    const source = read("app", "src", "apps", "agent-file-link.ts")
    expect(source).toContain("download: (href) => downloadHostFile(href)")
    expect(source).toContain("instanceTicketMinter()")
    expect(source).not.toContain("auth_token")
  })

  test("the Files browser reaches the same click, and has no href to leak", () => {
    const source = read("app", "src", "pages", "files.tsx")
    expect(source).toContain("downloadHostPath(entry().absolute)")
    expect(source).not.toContain("fileDownloadHref")
    expect(source).toContain('data-action="download-file"')
  })
})
