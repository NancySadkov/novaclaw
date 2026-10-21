import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { createHash } from "node:crypto"
import { parseCsp, rendererCsp, rendererCspDirectives } from "./csp"

const themePreloadSha256 = createHash("sha256")
  .update(readFileSync(join(import.meta.dirname, "../../../app/public/oc-theme-preload.js")))
  .digest("base64")

const RENDERER_CSP = rendererCsp(themePreloadSha256)
const RENDERER_CSP_DIRECTIVES = rendererCspDirectives(themePreloadSha256)


const dir = import.meta.dir
const source = (name: string) => readFileSync(join(dir, name), "utf8")

function withoutComments(code: string) {
  return code
    .split("\n")
    .filter((line) => {
      const trimmed = line.trimStart()
      return !trimmed.startsWith("//") && !trimmed.startsWith("*") && !trimmed.startsWith("/*")
    })
    .join("\n")
}

function functionBody(code: string, name: string): string {
  const start = code.indexOf(`function ${name}(`)
  expect(start, `windows.ts must still declare ${name}()`).toBeGreaterThanOrEqual(0)
  const rest = code.slice(start)
  const end = rest.indexOf("\nfunction ", 1)
  return end === -1 ? rest : rest.slice(0, end)
}

describe("renderer Content-Security-Policy", () => {
  const parsed = parseCsp(RENDERER_CSP)

  test("serializes every declared directive, and round-trips", () => {
    expect(Object.keys(parsed)).toEqual(Object.keys(RENDERER_CSP_DIRECTIVES))
    for (const [name, sources] of Object.entries(RENDERER_CSP_DIRECTIVES)) {
      expect(parsed[name]).toEqual([...sources])
    }
    expect(RENDERER_CSP).not.toContain(";;")
  })

  test("declares a default-src", () => {
    expect(parsed["default-src"], "an absent default-src leaves unnamed directives wide open").toBeDefined()
    expect(parsed["default-src"]!.length).toBeGreaterThan(0)
  })

  test("no directive is a bare wildcard, and none is empty", () => {
    for (const [name, sources] of Object.entries(parsed)) {
      expect(sources, `${name} must list sources; an empty directive is not 'none'`).not.toEqual([])
      expect(sources, `${name} regressed to a bare * wildcard`).not.toContain("*")
    }
  })

  test("script-src admits no remote origin and no eval", () => {
    const script = parsed["script-src"]!
    for (const forbidden of ["'unsafe-eval'", "http:", "https:", "data:", "*"]) {
      expect(script, `script-src must not carry ${forbidden}`).not.toContain(forbidden)
    }
    expect(
      script.some((s) => /^https?:\/\//.test(s)),
      "script-src must not name a remote host",
    ).toBe(false)
  })

  test("🔴 script-src grants NO inline execution — the theme preload is admitted by hash", () => {
    const script = parsed["script-src"]!
    expect(script, "'unsafe-inline' lets ANY injected inline script run in the bridge-holding renderer")
      .not.toContain("'unsafe-inline'")
    expect(script, "the theme preload must be admitted by the hash of the file vite inlines")
      .toContain(`'sha256-${themePreloadSha256}'`)
    expect(script, "dropping 'wasm-unsafe-eval' kills the wasm terminal and the shiki worker")
      .toContain("'wasm-unsafe-eval'")
  })

  test("🔴 an empty hash is REFUSED, not serialized", () => {
    expect(() => rendererCsp("")).toThrow(/theme-preload sha256 is empty/)
  })

  test("🔴 the build define that supplies the hash is actually configured", () => {
    const config = readFileSync(join(import.meta.dirname, "../../electron.vite.config.ts"), "utf8")
    expect(config).toContain("import.meta.env.NOVACLAW_THEME_PRELOAD_SHA256")
    expect(config).toContain("app/public/oc-theme-preload.js")
    expect(config).toContain('createHash("sha256")')
  })

  test("style-src keeps 'unsafe-inline'", () => {
    expect(parsed["style-src"]).toContain("'unsafe-inline'")
  })

  test("the execution and navigation directives are exactly 'none'", () => {
    for (const name of ["object-src", "base-uri", "form-action", "frame-ancestors"]) {
      expect(parsed[name], `${name} must stay 'none'`).toEqual(["'none'"])
    }
  })

  test("🔴 frame-src exists and does NOT reach the web", () => {
    expect(parsed["frame-src"], "without this directive frame-src falls back to default-src").toBeDefined()
    for (const remote of ["http:", "https:", "*", "ws:", "wss:"]) {
      expect(parsed["frame-src"], `a canvas could exfiltrate via ${remote}`).not.toContain(remote)
    }
  })

  test("🔴 frame-src still admits everything a canvas legitimately is", () => {
    for (const local of ["'self'", "nc:", "data:", "blob:"]) {
      expect(parsed["frame-src"], `${local} is what the canvases and the app actually frame`).toContain(local)
    }
  })

  test("the custom renderer scheme is admitted alongside 'self'", () => {
    for (const name of ["default-src", "script-src", "style-src", "worker-src"]) {
      expect(parsed[name], `${name} must admit the nc: renderer scheme`).toContain("nc:")
    }
  })
})

describe("the policy is actually applied to the renderer document", () => {
  const windows = source("windows.ts")

  test("windows.ts takes the policy from csp.ts rather than restating it", () => {
    expect(windows).toContain('from "./csp"')
    expect(withoutComments(windows), "a second, hand-written policy string would drift from the tested one")
      .not.toMatch(/["'`]default-src /)
  })

  test("🔴 both header seams exempt the canvas host from the app policy", () => {
    for (const name of ["addHtmlDocumentHeaders", "addRendererHeaders"]) {
      const body = withoutComments(functionBody(windows, name))
      expect(body, `${name} must recognise the embed document`).toContain("isHtmlEmbedDocument")
      expect(body, `${name} must give it the embed policy`).toContain("HTML_EMBED_CSP")
    }
  })

  test("the nc:// protocol seam sets it on renderer HTML", () => {
    const body = functionBody(windows, "addHtmlDocumentHeaders")
    expect(body).toContain("CSP_HEADER")
    expect(body).toContain("RENDERER_CSP")
  })

  test("the webRequest seam sets it on renderer HTML", () => {
    const body = functionBody(windows, "addRendererHeaders")
    expect(body).toContain("CSP_HEADER")
    expect(body).toContain("RENDERER_CSP")
    expect(body).toContain("isRendererUrl")
  })
})

describe("index.html carries no competing policy", () => {
  test("no <meta http-equiv=Content-Security-Policy>", () => {
    const html = readFileSync(join(dir, "../renderer/index.html"), "utf8")
    expect(html.toLowerCase()).not.toContain("content-security-policy")
  })
})
