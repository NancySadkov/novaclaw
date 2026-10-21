
import { beforeAll, describe, expect, mock, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

let newSessionCreateBody: typeof import("./submit").newSessionCreateBody
let DRAFT_FEATURE_NAMES: typeof import("./submit").DRAFT_FEATURE_NAMES

beforeAll(async () => {
  mock.module("@solidjs/router", () => ({
    useNavigate: () => () => undefined,
    useParams: () => ({}),
    useLocation: () => ({}),
    useSearchParams: () => [{}, () => undefined],
  }))
  const mod = await import("./submit")
  newSessionCreateBody = mod.newSessionCreateBody
  DRAFT_FEATURE_NAMES = mod.DRAFT_FEATURE_NAMES
})

const PACKAGES = path.join(import.meta.dir, "..", "..", "..", "..")
const FEATURE_SCHEMA = path.join(PACKAGES, "schema", "src", "session-feature.ts")
const SUBMIT = path.join(import.meta.dir, "submit.ts")

const read = (file: string) => {
  const text = fs.readFileSync(file, "utf8")
  expect(text.length, `${file} is empty or missing — has it moved?`).toBeGreaterThan(200)
  return text
}

const kernelFeatures = (): string[] => {
  const source = read(FEATURE_SCHEMA)
  const block = /export const Name = Schema\.Literals\(\[([\s\S]*?)\]\)/.exec(source)
  expect(block, "SessionFeature.Name is not where this test expects it in schema/src/session-feature.ts").not.toBeNull()
  return [...block![1]!.matchAll(/"([A-Za-z]+)"/g)].map((match) => match[1]!)
}

const base = { permissionMode: "ask", strict: undefined, mode: undefined, agent: undefined } as const

describe("a draft's Tuning switches reach session.create", () => {
  test("every kernel feature is a draft feature, and vice versa", () => {
    expect(
      [...DRAFT_FEATURE_NAMES].map(String).sort(),
      "submit.ts's switch list has drifted from SessionFeature.Name",
    ).toEqual(kernelFeatures().sort())
  })

  test("every switch the user set travels", () => {
    const features = Object.fromEntries(DRAFT_FEATURE_NAMES.map((name) => [name, true]))
    const body = newSessionCreateBody({ ...base, features }) as Record<string, unknown>
    const lost = DRAFT_FEATURE_NAMES.filter((name) => body[name] !== true)
    expect(
      lost.join(", "),
      "these switches were set on the draft and are missing from the create body — the composer accepted a stance the new chat will never have",
    ).toBe("")
  })

  test("a switch the user never touched is ABSENT, not false", () => {
    for (const features of [undefined, {}, { quality: true }]) {
      const body = newSessionCreateBody({ ...base, features }) as Record<string, unknown>
      const invented = DRAFT_FEATURE_NAMES.filter((name) => !(name in (features ?? {})) && Object.hasOwn(body, name))
      expect(
        invented.join(", "),
        `with features=${JSON.stringify(features)} the body INVENTED a stance — that defeats inheritance and stamps a default into every new chat`,
      ).toBe("")
    }
  })

  test("an explicit OFF travels as false", () => {
    const features = Object.fromEntries(DRAFT_FEATURE_NAMES.map((name) => [name, false]))
    const body = newSessionCreateBody({ ...base, features }) as Record<string, unknown>
    const lost = DRAFT_FEATURE_NAMES.filter((name) => body[name] !== false)
    expect(lost.join(", "), "an explicit OFF was dropped back to inherit — the user's stance was lost").toBe("")
  })

  test("the non-feature draft choices still map as before", () => {
    expect(newSessionCreateBody({ ...base, features: undefined })).toEqual({})
    expect(
      newSessionCreateBody({
        permissionMode: "plan",
        strict: undefined,
        features: undefined,
        mode: undefined,
        agent: undefined,
      }),
    ).toEqual({ permissionMode: "plan" })
    expect(
      newSessionCreateBody({
        permissionMode: "ask",
        strict: { enabled: true, attempts: 3 },
        features: undefined,
        mode: "goal-oriented",
        agent: undefined,
      }),
    ).toEqual({ strict: { enabled: true, attempts: 3 }, type: "goal-oriented" })
    expect(
      newSessionCreateBody({
        permissionMode: "ask",
        strict: undefined,
        features: undefined,
        mode: "interactive",
        agent: undefined,
      }),
    ).toEqual({})
  })

  test("🔴 the OWNER travels at creation, not on the first prompt", () => {
    expect(newSessionCreateBody({ ...base, features: undefined, agent: "umbris" })).toEqual({ agent: "umbris" })
  })

  test("the new-session create call actually uses the mapper", () => {
    const source = read(SUBMIT)
    expect(
      /\.create\(\s*\n?\s*newSessionCreateBody\(/.test(source),
      "submit.ts no longer builds the session.create body with newSessionCreateBody — the mapping under test is not the one that ships",
    ).toBe(true)
  })
})
