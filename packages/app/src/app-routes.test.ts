import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { MANIFEST_ROUTE_IDS, MANIFEST_ROUTE_TARGETS, manifestRoutePath } from "@novaclaw/core/app-route"


const SRC = path.resolve(import.meta.dir)

function sourceFiles(): string[] {
  return fs
    .readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .map((entry) => entry.split(path.sep).join("/"))
    .filter((rel) => /\.tsx?$/.test(rel) && !/\.test\.tsx?$/.test(rel))
    .filter((rel) => fs.statSync(path.join(SRC, rel)).isFile())
}

function read(rel: string): string {
  return fs.readFileSync(path.join(SRC, rel), "utf8")
}

const LEGACY_HREF_PATTERNS = [/\$\{base64Encode\([^)]*\)\}\//, /\$\{params\.dir\}\//]

describe("the legacy app shell stays collapsed", () => {
  test("no source file mentions the newLayoutDesigns flag", () => {
    const holders = sourceFiles().filter((rel) => read(rel).includes("newLayoutDesigns"))
    expect(
      holders,
      "The legacy-shell flag is deleted. A new one-boolean fork between two component trees is " +
        "ruling 13's forbidden shape — remap tokens instead.",
    ).toEqual([])
  })

  test("no source file imports the deleted legacy shell", () => {
    const holders = sourceFiles().filter((rel) => /["']@\/pages\/layout["']|["']\.\/layout["']/.test(read(rel)))
    expect(holders, "`@/pages/layout` (the 2,429-line legacy shell) is deleted.").toEqual([])
  })
})

describe("server-scoped provider ordering", () => {
  test("ServerSync initializes inside ServerSDK", () => {
    const app = read("app.tsx")
    const selected = app.slice(app.indexOf("function SelectedServerProviders"), app.indexOf("function DraftRoute"))
    const shared = app.slice(app.indexOf("function SharedProviders"), app.indexOf("type ServerScopedShellProps"))

    expect(selected).toMatch(/<ServerSDKProvider>\s*<ServerSyncProvider>/)
    expect(shared).not.toContain("<ServerSyncProvider>")
  })

  test("the shell supplies the directory-scoped SDK to every route", () => {
    const app = read("app.tsx")
    const selected = app.slice(app.indexOf("function SelectedServerProviders"), app.indexOf("function DraftRoute"))

    const sdk = selected.indexOf("<SDKProvider")
    expect(sdk, "no directory-scoped SDKProvider in the shared shell — a non-session route using " +
      "useSDK() will crash the window").toBeGreaterThan(-1)
    expect(sdk).toBeGreaterThan(selected.indexOf("<ServerSDKProvider>"))
    expect(selected).toContain("<DefaultDirectorySDK>")
    expect(app).toContain("sync().data.path.directory")
  })
})

describe("the legacy directory URL shape still resolves", () => {
  const routes = read("app.tsx")

  test("the app still produces legacy directory hrefs", () => {
    const producers = sourceFiles().filter(
      (rel) => rel !== "app.tsx" && LEGACY_HREF_PATTERNS.some((pattern) => pattern.test(read(rel))),
    )
    expect(producers.length, "no producer left — see the routes test below before deleting them").toBeGreaterThan(0)
  })

  test("app.tsx registers the redirect routes those hrefs land on", () => {
    for (const declaration of ['path="/:dir"', 'path="/:dir/session/:id?"']) {
      expect(
        routes.includes(declaration),
        `app.tsx must keep <Route ${declaration}>: notifications already in a user's tray and ` +
          "novaclaw:// deep links use that URL shape, and nothing else answers it.",
      ).toBe(true)
    }
  })
})

describe("persisted launcher routes are a closed build-owned vocabulary", () => {
  const routes = code("app.tsx")

  function routeBackedBuiltins(): Record<string, string> {
    const source = code("apps/builtins.tsx")
    const starts = [...source.matchAll(/^\s*id: "([a-z0-9-]+)",$/gm)]
    return Object.fromEntries(
      starts.flatMap((match, index) => {
        const body = source.slice(match.index, starts[index + 1]?.index ?? source.length)
        const route = /navigate\("(\/[^"]*)"\)/.exec(body)?.[1]
        return route ? [[match[1]!, route]] : []
      }),
    )
  }

  test("the shared ids are exactly the route-backed built-in app registry", () => {
    expect(MANIFEST_ROUTE_TARGETS as Readonly<Record<string, string>>).toEqual(routeBackedBuiltins())
  })

  test("every accepted route id resolves to an explicitly registered page", () => {
    const unresolved = MANIFEST_ROUTE_IDS.flatMap((id) => {
      const route = manifestRoutePath(id)
      return route && routes.includes(`<Route path="${route}"`) ? [] : [`${id} -> ${route ?? "(missing)"}`]
    })
    expect(
      unresolved,
      "A manifest route id is a promise that this build owns the target. Register the page in app.tsx " +
        "or remove the id from the shared manifest route contract.",
    ).toEqual([])
  })

  test("manifest launchers resolve ids instead of navigating persisted paths", () => {
    const source = code("apps/manifest-apps.ts")
    expect(source).toContain("manifestRoutePath(manifest.open.value)")
    expect(source).not.toContain("navigate(manifest.open.value)")
    expect(manifestRoutePath("/files")).toBeUndefined()
    expect(manifestRoutePath("stocks")).toBeUndefined()
  })
})


function code(rel: string): string {
  return read(rel)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1")
}

type GatedTile = { id: string; level: string; route: string | undefined }

function gatedTiles(): GatedTile[] {
  const source = code("apps/builtins.tsx")
  const starts = [...source.matchAll(/^\s*id: "([a-z0-9-]+)",$/gm)]
  return starts.flatMap((match, index) => {
    const body = source.slice(match.index, starts[index + 1]?.index ?? source.length)
    const level = /^\s*minLevel: "(\w+)",$/m.exec(body)?.[1]
    if (!level) return []
    return [{ id: match[1]!, level, route: /navigate\("(\/[^"]*)"\)/.exec(body)?.[1] }]
  })
}

function pageFileForRoute(route: string): string | undefined {
  const app = code("app.tsx")
  const escaped = route.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const component = new RegExp(`<Route path="${escaped}" component=\\{(\\w+)\\}`).exec(app)?.[1]
  if (!component) return undefined
  for (const entry of app.matchAll(/^import\s+(?:\{([^}]+)\}|(\w+))\s+from\s+"@\/(pages\/[^"]+)"/gm)) {
    const names = (entry[1] ?? entry[2] ?? "").split(",").map(
      (name) =>
        name
          .trim()
          .split(/\s+as\s+/)
          .pop()
          ?.trim() ?? "",
    )
    if (!names.includes(component)) continue
    for (const candidate of [`${entry[3]}.tsx`, `${entry[3]}.ts`, `${entry[3]}/index.tsx`]) {
      if (fs.existsSync(path.join(SRC, candidate))) return candidate
    }
  }
  const lazyImport = new RegExp(`const\\s+${component}\\s*=\\s*lazy\\(\\(\\)\\s*=>\\s*import\\("@/(pages/[^" ]+)"\\)`).exec(app)?.[1]
  if (lazyImport) {
    for (const candidate of [`${lazyImport}.tsx`, `${lazyImport}.ts`, `${lazyImport}/index.tsx`]) {
      if (fs.existsSync(path.join(SRC, candidate))) return candidate
    }
  }
  return undefined
}

function declaredLevels(source: string): string[] {
  return [...source.matchAll(/<RequiresLevel[^>]*?min=(?:"(\w+)"|\{([^}]+)\})/g)].flatMap((match) =>
    match[1] ? [match[1]] : [...match[2]!.matchAll(/"(normal|advanced|developer)"/g)].map((value) => value[1]!),
  )
}

describe("a level-gated ROUTE explains itself instead of bouncing", () => {
  const tiles = gatedTiles()

  test("the derivation still finds the gated tiles", () => {
    expect(tiles.length, "no minLevel tile parsed out of apps/builtins.tsx — the parser broke").toBeGreaterThan(0)
    expect(tiles.length, "sliced tiles disagree with the raw count of `minLevel:` in apps/builtins.tsx").toBe(
      code("apps/builtins.tsx").match(/^\s*minLevel: "\w+",$/gm)?.length ?? 0,
    )
  })

  test("every gated tile resolves to a page file", () => {
    const unresolved = tiles.filter((tile) => !tile.route || !pageFileForRoute(tile.route))
    expect(
      unresolved.map((tile) => `${tile.id} -> ${tile.route ?? "(no navigate)"}`),
      "a gated tile whose page cannot be located is NOT exempt — it is unchecked. Point the tile at a " +
        "route registered in app.tsx with an imported or explicitly lazy page component, or extend this resolver.",
    ).toEqual([])
  })

  test("every page behind a gated tile gates the route itself", () => {
    const ungated = tiles.flatMap((tile) => {
      const file = tile.route ? pageFileForRoute(tile.route) : undefined
      if (!file) return []
      const source = code(file)
      const levels = declaredLevels(source)
      if (!levels.includes(tile.level)) return [`${file} (tile ${tile.id}) has no <RequiresLevel min="${tile.level}">`]
      if (!source.includes("ExpertiseGate")) return [`${file} (tile ${tile.id}) gates without an explainer`]
      return []
    })
    expect(
      ungated,
      "a tile's minLevel only hides the ICON. The route is reachable by typed URL, OS notification and " +
        "shared link, so the page must gate itself at the same level and render @/components/expertise-gate.",
    ).toEqual([])
  })

  test("Registry remains developer gated inside Debug", () => {
    const file = pageFileForRoute("/debug/registry")
    expect(file).toBe("pages/registry.tsx")
    const source = code(file!)
    expect(declaredLevels(source)).toContain("developer")
    expect(source).toContain("ExpertiseGate")
  })

  test("no page falls back to a redirect", () => {
    const bouncing = sourceFiles()
      .filter((rel) => rel.startsWith("pages/"))
      .filter((rel) => {
        const source = code(rel)
        return source.includes("RequiresLevel") && /fallback=\{\s*<Navigate/.test(source)
      })
    expect(
      bouncing,
      "a level-gated page must render an explainer (see @/components/expertise-gate), never redirect: " +
        "a deep link that silently returns the user home teaches them nothing and hides the unlock.",
    ).toEqual([])
  })
})
