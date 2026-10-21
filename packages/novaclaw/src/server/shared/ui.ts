import { HTML_EMBED_CSP, isHtmlEmbedDocument } from "@novaclaw/schema/html-embed"
import { FSUtil } from "@novaclaw/core/fs-util"
import { Effect } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { createHash } from "node:crypto"

let embeddedUIPromise: Promise<Record<string, string> | null> | undefined

export const csp = (hash = "") =>
  `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'${hash ? ` 'sha256-${hash}'` : ""}; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; media-src 'self' data:; connect-src * data:`
export const DEFAULT_CSP = csp()

export function themePreloadHash(body: string) {
  return body.match(/<script\b(?![^>]*\bsrc\s*=)[^>]*\bid=(['"])oc-theme-preload-script\1[^>]*>([\s\S]*?)<\/script>/i)
}

export function cspForHtml(body: string, pathname = "") {
  if (isHtmlEmbedDocument(pathname)) return HTML_EMBED_CSP
  const match = themePreloadHash(body)
  return csp(match ? createHash("sha256").update(match[2]).digest("base64") : "")
}

export function embeddedUI(disableEmbeddedWebUi: boolean) {
  if (disableEmbeddedWebUi) return Promise.resolve(null)
  return (embeddedUIPromise ??=
    // @ts-expect-error - generated file at build time
    import("novaclaw-web-ui.gen.ts").then((module) => module.default as Record<string, string>).catch(() => null))
}

function apiRootPage() {
  const body = `<!doctype html>
<meta charset="utf-8">
<title>NovaClaw API</title>
<style>
  :root { color-scheme: light dark }
  body { font: 15px/1.6 system-ui, sans-serif; max-width: 34rem; margin: 12vh auto; padding: 0 1.5rem }
  code { background: color-mix(in oklab, currentColor 12%, transparent); padding: .1em .35em; border-radius: .3em }
  .ok { color: #16a34a; font-weight: 600 }
</style>
<h1>NovaClaw API</h1>
<p class="ok">This server is running correctly.</p>
<p>
  It serves the JSON API only — there is no page here. You are seeing this instead of
  <code>{"error":"Not Found"}</code> because a browser asked for <code>/</code>.
</p>
<p>
  <strong>Looking for the app?</strong> Start the <code>webapp</code> dev server and open
  <a href="http://localhost:3000">http://localhost:3000</a>. It talks to this one.
</p>
<p>To check this server directly, try <code>/api/session</code> or <code>/api/recipe</code>.</p>`
  return HttpServerResponse.text(body, { headers: { "content-type": "text/html; charset=utf-8" } })
}

function notFound() {
  return HttpServerResponse.jsonUnsafe({ error: "Not Found" }, { status: 404 })
}

const HASHED_ASSET = /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/

function cacheControlFor(file: string, mime: string) {
  if (mime.startsWith("text/html")) return "no-cache"
  if (HASHED_ASSET.test(file)) return "public, max-age=31536000, immutable"
  return "public, max-age=3600, must-revalidate"
}

interface EmbeddedAsset {
  readonly body: Uint8Array
  readonly etag: string
}

const embeddedAssets = new WeakMap<Record<string, string>, Map<string, EmbeddedAsset>>()

function embeddedUIResponse(file: string, asset: EmbeddedAsset, ifNoneMatch?: string) {
  const mime = FSUtil.mimeType(file)
  const { body, etag } = asset
  if (ifNoneMatch && ifNoneMatch.split(",").some((candidate) => candidate.trim() === etag)) {
    return HttpServerResponse.empty({
      status: 304,
      headers: new Headers({ etag, "cache-control": cacheControlFor(file, mime) }),
    })
  }
  const headers = new Headers({ "content-type": mime, etag, "cache-control": cacheControlFor(file, mime) })
  if (mime.startsWith("text/html")) {
    headers.set("content-security-policy", cspForHtml(new TextDecoder().decode(body), file))
  }
  return HttpServerResponse.raw(body, { headers })
}

export function serveEmbeddedUIEffect(
  requestPath: string,
  fs: FSUtil.Interface,
  embeddedWebUI: Record<string, string>,
  ifNoneMatch?: string,
) {
  const file = embeddedWebUI[requestPath.replace(/^\//, "")] ?? embeddedWebUI["index.html"] ?? null
  if (!file) return Effect.succeed(notFound())

  let assets = embeddedAssets.get(embeddedWebUI)
  if (!assets) {
    assets = new Map()
    embeddedAssets.set(embeddedWebUI, assets)
  }
  const cached = assets.get(file)
  if (cached) return Effect.succeed(embeddedUIResponse(file, cached, ifNoneMatch))

  return fs.readFile(file).pipe(
    Effect.map((body) => {
      const asset = {
        body,
        etag: `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`,
      }
      assets!.set(file, asset)
      return embeddedUIResponse(file, asset, ifNoneMatch)
    }),
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(notFound())),
  )
}

export function serveUIEffect(
  request: HttpServerRequest.HttpServerRequest,
  services: {
    fs: FSUtil.Interface
    disableEmbeddedWebUi: boolean
    embeddedWebUI?: Record<string, string>
  },
) {
  return Effect.gen(function* () {
    const embeddedWebUI =
      services.embeddedWebUI ?? (yield* Effect.promise(() => embeddedUI(services.disableEmbeddedWebUi)))
    const path = new URL(request.url, "http://localhost").pathname
    if (!embeddedWebUI) return path === "/" ? apiRootPage() : notFound()
    return yield* serveEmbeddedUIEffect(path, services.fs, embeddedWebUI, request.headers["if-none-match"])
  })
}
