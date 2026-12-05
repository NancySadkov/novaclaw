import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import path from "path"

import { schemaTypeNames } from "../script/emitter"


const root = path.resolve(import.meta.dir, "../../../..")
const specPath = path.join(root, "packages/sdk/openapi.json")
const genDir = path.join(root, "packages/sdk/js/src/v2/gen")

const REGEN = "bun run --cwd packages/sdk/js regen"

type Document = {
  paths: Record<string, Record<string, { operationId?: string } | undefined>>
  components: { schemas: Record<string, unknown> }
}

const METHODS = ["get", "post", "put", "delete", "patch"] as const


type Schema = {
  anyOf?: Schema[]
  oneOf?: Schema[]
  properties?: Record<string, Schema>
  required?: string[]
  type?: string
}

type SchemaDocument = {
  paths: Record<
    string,
    Partial<Record<(typeof METHODS)[number], { requestBody?: { content?: Record<string, { schema?: Schema }> } }>>
  >
  components: { schemas: Record<string, unknown> }
}

const NULLABLE_REQUEST_FIELDS = [
  "PATCH /api/messenger/account/{accountID}/chats/{chatID}/source access",
  "PATCH /api/session/{sessionID} archived (optional)",
  "PATCH /api/session/{sessionID} device (optional)",
  "POST /api/session/{sessionID}/strict strict",
  "POST /api/session/{sessionID}/feature enabled",
  "POST /api/session/{sessionID}/model model",
  "PUT /api/clock at",
  "PUT /api/operator about (optional)",
  "PUT /api/operator accountName (optional)",
  "PUT /api/operator birthdate (optional)",
  "PUT /api/train/plan/{agentID} memoryBudget (optional)",
  "PUT /api/train/plan/{agentID} epochs (optional)",
  "PUT /api/train/plan/{agentID} noThinkShare (optional)",
  "PUT /api/train/plan/{agentID} sleepAt (optional)",
] as const

const NULLABLE_REQUIRED_FLOOR = 37

function unionOptions(schema: Schema | undefined): Schema[] | undefined {
  return (schema?.anyOf ?? schema?.oneOf)?.flatMap((item) => unionOptions(item) ?? [item])
}

function isNullable(schema: Schema | undefined): boolean {
  return !!unionOptions(schema)?.some((item) => item.type === "null")
}

function exportedType(source: string, name: string): string | undefined {
  const start = source.indexOf(`export type ${name} = `)
  if (start < 0) return undefined
  const end = source.indexOf("\nexport ", start + 1)
  return source.slice(start, end < 0 ? undefined : end)
}

const GENERATE_TIMEOUT_MS = 60_000

const SCHEMA_NAME_FINGERPRINT = "0b3393ca5a0e19cd4f2d5dd3ad396e084c0a38ed5b669140d1f2fd59d99d1a9a"

function describeDrift(committed: Document, fresh: Document): string {
  const lines: string[] = []
  const report = (label: string, before: string[], after: string[]) => {
    const added = after.filter((name) => !before.includes(name))
    const removed = before.filter((name) => !after.includes(name))
    for (const name of added) lines.push(`  + ${label} ${name} (in the protocol, missing from the committed spec)`)
    for (const name of removed) lines.push(`  - ${label} ${name} (in the committed spec, gone from the protocol)`)
  }
  report("path", Object.keys(committed.paths), Object.keys(fresh.paths))
  report("schema", Object.keys(committed.components.schemas), Object.keys(fresh.components.schemas))
  for (const name of Object.keys(fresh.components.schemas)) {
    if (!(name in committed.components.schemas)) continue
    const before = JSON.stringify(committed.components.schemas[name])
    const after = JSON.stringify(fresh.components.schemas[name])
    if (before !== after) lines.push(`  ~ schema ${name} changed shape`)
  }
  for (const name of Object.keys(fresh.paths)) {
    if (!(name in committed.paths)) continue
    if (JSON.stringify(committed.paths[name]) !== JSON.stringify(fresh.paths[name]))
      lines.push(`  ~ path ${name} changed shape`)
  }
  return lines.length > 0 ? lines.join("\n") : "  (no structural difference — formatting or key order only)"
}

describe("the SDK's generated artifacts", () => {
  test("the public schema naming table changes only deliberately", async () => {
    const document = (await Bun.file(specPath).json()) as Document
    const mapping = [...schemaTypeNames(document as any)]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([source, emitted]) => `${source} -> ${emitted}`)
    const fingerprint = createHash("sha256").update(mapping.join("\n")).digest("hex")
    expect(
      fingerprint,
      [
        "The owned emitter's public schema naming table changed.",
        "Review this mapping before updating SCHEMA_NAME_FINGERPRINT:",
        ...mapping.map((line) => `  ${line}`),
      ].join("\n"),
    ).toBe(SCHEMA_NAME_FINGERPRINT)
  })

  test(
    "openapi.json is what packages/protocol generates today",
    async () => {
      const child = Bun.spawn([process.execPath, "run", "dev", "generate"], {
        cwd: path.join(root, "packages/novaclaw"),
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, NOVACLAW_DB: ":memory:" },
      })
      const [fresh, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ])
      expect(exitCode, `\`bun dev generate\` failed:\n${stderr}`).toBe(0)
      expect(fresh.length, `\`bun dev generate\` produced no document:\n${stderr}`).toBeGreaterThan(1000)

      const committed = await Bun.file(specPath).text()
      if (fresh === committed) return

      const summary = describeDrift(JSON.parse(committed) as Document, JSON.parse(fresh) as Document)
      throw new Error(
        [
          "packages/sdk/openapi.json is STALE — the HttpApi in packages/protocol no longer projects to it.",
          "",
          summary,
          "",
          `Fix:  ${REGEN}`,
        ].join("\n"),
      )
    },
    GENERATE_TIMEOUT_MS,
  )

  test("the typed client exposes exactly the routes the spec declares", async () => {
    const document = (await Bun.file(specPath).json()) as Document
    const sdk = await Bun.file(path.join(genDir, "sdk.gen.ts")).text()

    const emitted = new Set<string>()
    for (const match of sdk.matchAll(
      /\.(get|post|put|delete|patch)<[\s\S]{0,400}?>\(\s*\{[\s\S]{0,400}?url: "([^"]+)"/g,
    ))
      emitted.add(`${match[1]!.toUpperCase()} ${match[2]!}`)

    const declared = new Set<string>()
    for (const [route, item] of Object.entries(document.paths))
      for (const method of METHODS) if (item[method]) declared.add(`${method.toUpperCase()} ${route}`)

    const missing = [...declared].filter((operation) => !emitted.has(operation)).sort()
    const extra = [...emitted].filter((operation) => !declared.has(operation)).sort()

    expect(
      { missing, extra },
      [
        "src/v2/gen/sdk.gen.ts does not match packages/sdk/openapi.json.",
        `  missing from the client: ${missing.join(", ") || "none"}`,
        `  present only in the client: ${extra.join(", ") || "none"}`,
        `Fix:  ${REGEN}`,
      ].join("\n"),
    ).toEqual({ missing: [], extra: [] })
    expect(declared.size).toBeGreaterThan(200)
    expect(emitted.size).toBe(declared.size)
  })

  test("the committed spec still lets callers send the nulls the contract defines", async () => {
    const document = (await Bun.file(specPath).json()) as SchemaDocument

    const nullable: string[] = []
    let requiredAndNullable = 0
    for (const [route, item] of Object.entries(document.paths)) {
      for (const method of METHODS) {
        const schema = item[method]?.requestBody?.content?.["application/json"]?.schema
        if (!schema?.properties) continue
        const required = new Set(schema.required ?? [])
        for (const [field, property] of Object.entries(schema.properties))
          if (isNullable(property))
            nullable.push(`${method.toUpperCase()} ${route} ${field}${required.has(field) ? "" : " (optional)"}`)
      }
    }

    const walked = new WeakSet<object>()
    const count = (node: unknown): void => {
      if (!node || typeof node !== "object") return
      if (Array.isArray(node)) return node.forEach(count)
      if (walked.has(node)) return
      walked.add(node)
      const schema = node as Schema
      if (schema.properties) {
        const required = new Set(schema.required ?? [])
        for (const [field, property] of Object.entries(schema.properties))
          if (required.has(field) && isNullable(property)) requiredAndNullable++
      }
      for (const value of Object.values(node)) count(value)
    }
    count(document.paths)
    count(document.components.schemas)

    expect(
      nullable.sort(),
      [
        "packages/sdk/openapi.json no longer offers `null` on every request-body field the protocol",
        "declares as `Schema.NullOr`. On the per-session override routes `null` is what CLEARS the",
        "override so the session inherits from its parent chain — dropping it makes `inherit` unsendable.",
        `Fix:  ${REGEN}  (after fixing \`stripOptionalNull\` in packages/novaclaw/…/httpapi/public.ts)`,
      ].join("\n"),
    ).toEqual([...NULLABLE_REQUEST_FIELDS].sort())

    expect(
      requiredAndNullable,
      `only ${requiredAndNullable} required-and-nullable properties remain in the committed spec (floor ${NULLABLE_REQUIRED_FLOOR}) — the transform is eating nulls again.`,
    ).toBeGreaterThanOrEqual(NULLABLE_REQUIRED_FLOOR)
  })

  test("the typed client carries those nulls into TypeScript", async () => {
    const types = await Bun.file(path.join(genDir, "types.gen.ts")).text()
    const expected = [
      ["V2SessionSwitchStrictData", "strict: SessionStrictOverride | null"],
      ["V2SessionSwitchFeatureData", "enabled: boolean | null"],
      ["V2SessionUpdateData", "archived?: number | null"],
    ] as const

    for (const [name, member] of expected) {
      const body = exportedType(types, name)
      expect(body, `src/v2/gen/types.gen.ts no longer exports ${name}`).toBeDefined()
      expect(
        body,
        `${name} lost \`${member}\` — a typed caller can no longer clear this override.\nFix:  ${REGEN}`,
      ).toContain(member)
    }
  })

  test("every schema the spec declares reaches the typed client", async () => {
    const document = (await Bun.file(specPath).json()) as Document
    const types = await Bun.file(path.join(genDir, "types.gen.ts")).text()

    const emitted = new Set([...types.matchAll(/^export type ([A-Za-z0-9_]+)/gm)].map((m) => m[1]!.toLowerCase()))
    const plain = Object.keys(document.components.schemas).filter((name) => /^[A-Za-z][A-Za-z0-9]*$/.test(name))
    const missing = plain.filter((name) => !emitted.has(name.toLowerCase())).sort()

    expect(
      missing,
      [
        "packages/sdk/openapi.json declares schemas that src/v2/gen/types.gen.ts does not emit — the",
        "typed client is stale against the spec (the route check above cannot see this).",
        `Fix:  ${REGEN}`,
      ].join("\n"),
    ).toEqual([])
    expect(plain.length).toBeGreaterThan(400)
  })
})
