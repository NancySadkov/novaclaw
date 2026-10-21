import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { CASES } from "./glob-conformance-corpus"

const { minimatch } = (await import("minimatch" as string)) as {
  minimatch: (path: string, pattern: string, options: { dot: boolean; nocase: boolean }) => boolean
}

const expected = CASES.map((c) => minimatch(c.path, c.pattern, { dot: c.dot ?? false, nocase: c.nocase ?? false }))
writeFileSync(join(import.meta.dir, "glob-conformance-expected.json"), JSON.stringify(expected))
console.log(`recorded ${expected.length} answers from minimatch; ${expected.filter(Boolean).length} true`)
