import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { CASES } from "./json-schema-conformance-corpus"

const { default: Ajv } = (await import("ajv" as string)) as {
  default: new (options: object) => {
    validate: (schema: unknown, value: unknown) => boolean
    errors?: ReadonlyArray<{ instancePath: string; keyword: string }> | null
  }
}
const ajv = new Ajv({ allErrors: true, allowUnionTypes: true, strict: false, validateFormats: false })

export interface Recorded {
  readonly ok: boolean
  readonly errors: ReadonlyArray<string>
  readonly threw?: string
}

const recorded: Recorded[] = CASES.map((c) => {
  try {
    const ok = ajv.validate(c.schema, c.value)
    const errors = [...new Set((ajv.errors ?? []).map((e) => `${e.instancePath || "/"}:${e.keyword}`))].sort()
    return { ok, errors }
  } catch (error) {
    return { ok: false, errors: [], threw: error instanceof Error ? error.message : String(error) }
  }
})
writeFileSync(join(import.meta.dir, "json-schema-conformance-expected.json"), JSON.stringify(recorded, null, 1))
console.log(
  `recorded ${recorded.length} verdicts from ajv; ${recorded.filter((r) => r.ok).length} ok, ${recorded.filter((r) => r.threw).length} threw`,
)
