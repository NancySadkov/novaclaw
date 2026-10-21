import { afterEach, describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionTable } from "@novaclaw/core/session/sql"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffectShared } from "../lib/effect"
import { httpApiLayer, requestInDirectory } from "./httpapi-layer"


const it = testEffectShared(Layer.mergeAll(Database.defaultLayer, httpApiLayer))

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

const json = (method: string, body: unknown) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
})

interface Page {
  readonly rowCount: number
  readonly rows: ReadonlyArray<{ readonly rowid: number; readonly values: Record<string, unknown> }>
}

const readRows = (directory: string, table: string) =>
  Effect.gen(function* () {
    const res = yield* requestInDirectory(`/registry/rows?table=${table}&limit=500`, directory)
    const body = yield* res.text
    return { status: res.status, body, page: JSON.parse(body) as Page }
  })

const insert = (directory: string, table: string, values: Record<string, unknown>) =>
  Effect.gen(function* () {
    const res = yield* requestInDirectory("/registry/row/insert", directory, json("POST", { table, values }))
    return { status: res.status, body: yield* res.text }
  })

const SECRET = "sk-live-registry-tier-probe"
const credentialRow = {
  id: "cred_registry_tier_probe",
  label: "registry-tier-probe",
  value: SECRET,
  time_created: 1,
  time_updated: 1,
}

const enterDeveloperMode = (directory: string) =>
  Effect.gen(function* () {
    const res = yield* requestInDirectory("/config", directory, json("PATCH", { expertise: "developer" }))
    expect(res.status).toBe(200)
    expect(JSON.parse(yield* res.text).expertise).toBe("developer")
  })

describe("the /registry routes act at the agent tier by default", () => {
  it.instance(
    "an insert naming the permission kernel is REFUSED, and the table is unchanged",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const before = yield* readRows(test.directory, "session_auto_grant")
        expect(before.status).toBe(200)

        const res = yield* insert(test.directory, "session_auto_grant", {
          session_id: "ses_registry_tier_probe",
          mode: "yolo",
          justification: "agent-authored",
          at: 1,
        })

        expect(res.status).toBe(400)
        const body: Record<string, unknown> = JSON.parse(res.body)
        expect(body._tag).toBe("InvalidRequestError")
        expect(String(body.message)).toContain("permission kernel")

        const after = yield* readRows(test.directory, "session_auto_grant")
        expect(after.page.rowCount).toBe(before.page.rowCount)
        expect(after.page.rows.map((row) => row.values.session_id)).not.toContain("ses_registry_tier_probe")
      }),
    { git: true, config: { formatter: false } },
  )

  it.instance(
    "GET /registry/rows redacts a stored credential",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        expect((yield* insert(test.directory, "credential", credentialRow)).status).toBe(200)

        const page = (yield* readRows(test.directory, "credential")).page
        const row = page.rows.find((entry) => entry.values.id === credentialRow.id)
        expect(row).toBeDefined()

        expect(row!.values.value).not.toBe(SECRET)
        expect(String(row!.values.value)).toContain("redacted")
        expect(row!.values.label).toBe(credentialRow.label)
      }),
    { git: true, config: { formatter: false } },
  )

  it.instance(
    "CONTROL: an ordinary, non-kernel table still accepts an agent-tier write",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const res = yield* insert(test.directory, "data_migration", {
          name: "registry-tier-probe",
          time_completed: 1,
        })
        expect(res.status).toBe(200)

        const page = (yield* readRows(test.directory, "data_migration")).page
        expect(page.rows.map((row) => row.values.name)).toContain("registry-tier-probe")
      }),
    { git: true, config: { formatter: false } },
  )
})

describe("CONTROL: Developer mode keeps the Registry app's full reach", () => {
  it.instance(
    "the same credential row comes back with its real value",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        expect((yield* insert(test.directory, "credential", credentialRow)).status).toBe(200)

        yield* enterDeveloperMode(test.directory)

        const page = (yield* readRows(test.directory, "credential")).page
        const row = page.rows.find((entry) => entry.values.id === credentialRow.id)
        expect(row?.values.value).toBe(SECRET)
      }),
    { git: true, config: { formatter: false } },
  )

  it.instance(
    "a human may still write a protected (kernel) table by hand",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        yield* enterDeveloperMode(test.directory)
        const { db } = yield* Database.Service
        yield* db
          .insert(SessionTable)
          .values({
            id: SessionSchema.ID.make("ses_registry_tier_probe"),
            slug: "registry-tier-probe",
            directory: test.directory,
            title: "registry-tier-probe",
            version: "test",
          })
          .run()
          .pipe(Effect.orDie)

        const res = yield* insert(test.directory, "session_auto_grant", {
          session_id: "ses_registry_tier_probe",
          mode: "yolo",
          justification: "developer-mode-probe",
          at: 1,
        })
        expect(res.status, res.body).toBe(200)

        const page = (yield* readRows(test.directory, "session_auto_grant")).page
        expect(page.rows.map((row) => row.values.session_id)).toContain("ses_registry_tier_probe")
      }),
    { git: true, config: { formatter: false } },
  )
})
