import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { stripComments } from "./lib/source-scan"

const PACKAGES = path.resolve(import.meta.dir, "..", "..")
const SOURCE_ROOTS = ["core/src", "novaclaw/src", "server/src"].map((root) => path.join(PACKAGES, root))

const REPLICATION_READS_WHOLE_LOG = ["novaclaw/src/server/routes/instance/httpapi/handlers/sync.ts"]

const FILTER_END = /\.(?:all|get|run|iterate|values)\(\)|\.(?:orderBy|groupBy|limit)\(/

const readsOfEventTable = (code: string): string[] => {
  const reads: string[] = []
  let at = code.indexOf(".from(EventTable)")
  while (at !== -1) {
    const rest = code.slice(at)
    const end = rest.search(FILTER_END)
    reads.push(end === -1 ? rest.slice(0, 600) : rest.slice(0, end))
    at = code.indexOf(".from(EventTable)", at + 1)
  }
  return reads
}

const narrowedByIndex = (statement: string) => /EventTable\.(?:aggregate_id|id)\b/.test(statement)

const sourceFiles = (root: string): string[] =>
  fs.existsSync(root)
    ? fs
        .readdirSync(root, { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".ts") && !name.includes(".test.") && !name.includes(`${path.sep}gen${path.sep}`))
        .map((name) => path.join(root, name))
    : []

const files = SOURCE_ROOTS.flatMap(sourceFiles).map((file) => ({
  name: path.relative(PACKAGES, file).split(path.sep).join("/"),
  reads: readsOfEventTable(stripComments(fs.readFileSync(file, "utf8"), file)),
}))

describe("reads of the event log go through its aggregate index", () => {
  test("no read of the event table outside replication scans the whole log", () => {
    const offenders = files
      .filter((file) => !REPLICATION_READS_WHOLE_LOG.includes(file.name))
      .flatMap((file) => file.reads.filter((read) => !narrowedByIndex(read)).map(() => file.name))
    expect(offenders, "a read of `event` filtered by type alone scans the whole log on the server's only thread").toEqual([])
  })

  test("the guard catches the history prune that froze the live server", () => {
    const frozeTheServer = `db.select({ id: EventTable.id, aggregate: EventTable.aggregate_id, seq: EventTable.seq })
      .from(EventTable)
      .where(and(eq(EventTable.type, "session.updated.2"), sql\`json_type(...) IS NOT NULL\`))
      .orderBy(EventTable.aggregate_id, EventTable.seq)
      .all()`
    const reads = readsOfEventTable(frozeTheServer)
    expect(reads).toHaveLength(1)
    expect(narrowedByIndex(reads[0]!)).toBe(false)
  })

  test("the guard can still see the event reads it is for", () => {
    const seen = files.reduce((count, file) => count + file.reads.length, 0)
    expect(seen).toBeGreaterThan(8)
    expect(files.some((file) => file.name === REPLICATION_READS_WHOLE_LOG[0] && file.reads.length > 0)).toBe(true)
  })
})
