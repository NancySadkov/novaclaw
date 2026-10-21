import { expect, test } from "bun:test"
import { HTML_EMBED_CSP, HTML_EMBED_PATH, htmlEmbedCspMeta, isHtmlEmbedDocument } from "./html-embed"

test("🔴 the policy closes the network and leaves the drawing alone", () => {
  expect(HTML_EMBED_CSP).toContain("default-src 'none'")
  expect(HTML_EMBED_CSP).toContain("script-src 'unsafe-inline'")
  expect(HTML_EMBED_CSP).toContain("style-src 'unsafe-inline'")
  expect(HTML_EMBED_CSP).toContain("img-src data: blob:")
})

test("no remote origin appears anywhere in the policy", () => {
  for (const remote of ["https:", "http:", "*", "ws:", "wss:"]) {
    expect(HTML_EMBED_CSP).not.toContain(remote)
  }
})

test("the embed document is recognised however its path is spelled", () => {
  expect(isHtmlEmbedDocument("embed.html")).toBe(true)
  expect(isHtmlEmbedDocument("/embed.html")).toBe(true)
  expect(isHtmlEmbedDocument("C:\\dist\\renderer\\embed.html")).toBe(true)
  expect(isHtmlEmbedDocument("/opt/novaclaw/web/embed.html")).toBe(true)
})

test("🔴 nothing else gets the embed policy, above all not the app shell", () => {
  expect(isHtmlEmbedDocument("index.html")).toBe(false)
  expect(isHtmlEmbedDocument("/index.html")).toBe(false)
  expect(isHtmlEmbedDocument("/assets/not-embed.html")).toBe(false)
  expect(isHtmlEmbedDocument("/embed.html.map")).toBe(false)
  expect(isHtmlEmbedDocument("")).toBe(false)
})

test("the meta tag carries the same policy as the header", () => {
  expect(htmlEmbedCspMeta()).toBe(`<meta http-equiv="Content-Security-Policy" content="${HTML_EMBED_CSP}">`)
})

test("the path is a bare relative name", () => {
  expect(HTML_EMBED_PATH).toBe("embed.html")
  expect(HTML_EMBED_PATH.startsWith("/")).toBe(false)
})
