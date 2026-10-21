import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"

const SRC = path.resolve(import.meta.dir)

const read = (rel: string) => readFileSync(path.join(SRC, rel), "utf8")

const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1")

describe("opening a worker opens the WORKER's tab", () => {
  test("app.tsx decides from the route's own session, not the lineage root", () => {
    const app = code(read("app.tsx"))
    expect(
      app,
      "`session.root.parentID` is always undefined, so the worker flag never applies — read the resolved session",
    ).not.toContain("session.root.parentID")
    expect(app).toContain('session.session.type === "sub-agent"')
    expect(app).toContain("worker: true")
  })

  test("titlebar does not collapse a sub-agent route onto its parent's session", () => {
    const titlebar = code(read("components/titlebar.tsx"))
    expect(
      titlebar,
      "collapsing a sub-agent to `s.parentID ?? s.id` creates the anonymous parent tab the strip then folds away",
    ).not.toContain("s.parentID ?? s.id")
    expect(titlebar).toContain("collapsesIntoParent(s)")
    expect(titlebar).toContain("worker: true")
  })
})
