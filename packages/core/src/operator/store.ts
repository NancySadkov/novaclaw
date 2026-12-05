import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto"
import { eq } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"
import { InstanceOperatorTable } from "./operator.sql"

type Db = Database.Interface["db"]

const ROW = 1
const ABOUT_LIMIT = 4000
const QUESTION_LIMIT = 200

export interface Facts {
  readonly birthdate?: string
  readonly about?: string
  readonly shared: boolean
  readonly secretQuestion?: string
  readonly hasSecretAnswer: boolean
}

export interface Patch {
  readonly birthdate?: string | null
  readonly about?: string | null
  readonly shared?: boolean
}

export class InvalidOperatorFact extends Error {}

const BIRTHDATE = /^(\d{4})-(\d{2})-(\d{2})$/

export const isBirthdate = (text: string, now: number = Date.now()): boolean => {
  const parts = BIRTHDATE.exec(text)
  if (!parts) return false
  const at = Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]))
  return new Date(at).toISOString().slice(0, 10) === text && at <= now && Number(parts[1]) >= 1900
}

export const normalizedAnswer = (answer: string): string => answer.trim().replace(/\s+/g, " ").toLocaleLowerCase()

export const hashAnswer = (answer: string): string => {
  const salt = randomBytes(16)
  return `scrypt$${salt.toString("hex")}$${scryptSync(normalizedAnswer(answer), salt, 32).toString("hex")}`
}

export const answerMatches = (answer: string, stored: string): boolean => {
  const [scheme, salt, hash] = stored.split("$")
  if (scheme !== "scrypt" || !salt || !hash) return false
  const expected = Buffer.from(hash, "hex")
  const actual = scryptSync(normalizedAnswer(answer), Buffer.from(salt, "hex"), expected.length)
  return timingSafeEqual(actual, expected)
}

const blankToNull = (text: string | null | undefined): string | null | undefined =>
  text === undefined ? undefined : text === null || text.trim() === "" ? null : text.trim()

const row = (db: Db) =>
  db
    .select()
    .from(InstanceOperatorTable)
    .where(eq(InstanceOperatorTable.id, ROW))
    .get()
    .pipe(Effect.orDie)

const upsert = (db: Db, values: Partial<typeof InstanceOperatorTable.$inferInsert>) =>
  Object.keys(values).length === 0
    ? Effect.void
    : db
    .insert(InstanceOperatorTable)
    .values({ id: ROW, ...values })
    .onConflictDoUpdate({ target: InstanceOperatorTable.id, set: values })
    .run()
    .pipe(Effect.asVoid, Effect.orDie)

export const facts = (db: Db): Effect.Effect<Facts> =>
  row(db).pipe(
    Effect.map((found) => ({
      ...(found?.birthdate ? { birthdate: found.birthdate } : {}),
      ...(found?.about ? { about: found.about } : {}),
      shared: found?.shared ?? true,
      ...(found?.secret_question ? { secretQuestion: found.secret_question } : {}),
      hasSecretAnswer: Boolean(found?.secret_answer_hash),
    })),
  )

export const save = (db: Db, patch: Patch): Effect.Effect<Facts, InvalidOperatorFact> =>
  Effect.gen(function* () {
    const birthdate = blankToNull(patch.birthdate)
    if (typeof birthdate === "string" && !isBirthdate(birthdate))
      return yield* Effect.fail(new InvalidOperatorFact("A birthdate is a past date written as yyyy-mm-dd."))
    const about = blankToNull(patch.about)
    if (typeof about === "string" && about.length > ABOUT_LIMIT)
      return yield* Effect.fail(new InvalidOperatorFact(`About is limited to ${ABOUT_LIMIT} characters.`))
    const values = {
      ...(birthdate === undefined ? {} : { birthdate }),
      ...(about === undefined ? {} : { about }),
      ...(patch.shared === undefined ? {} : { shared: patch.shared }),
    }
    yield* upsert(db, values)
    return yield* facts(db)
  })

export const setSecret = (db: Db, question: string, answer: string): Effect.Effect<Facts, InvalidOperatorFact> =>
  Effect.gen(function* () {
    const asked = question.trim()
    if (asked === "" || asked.length > QUESTION_LIMIT)
      return yield* Effect.fail(new InvalidOperatorFact(`A secret question has 1 to ${QUESTION_LIMIT} characters.`))
    if (normalizedAnswer(answer) === "") return yield* Effect.fail(new InvalidOperatorFact("A secret answer cannot be empty."))
    yield* upsert(db, { secret_question: asked, secret_answer_hash: hashAnswer(answer) })
    return yield* facts(db)
  })

export const clearSecret = (db: Db): Effect.Effect<Facts> =>
  upsert(db, { secret_question: null, secret_answer_hash: null }).pipe(Effect.andThen(facts(db)))

export const verify = (db: Db, answer: string): Effect.Effect<boolean> =>
  row(db).pipe(Effect.map((found) => (found?.secret_answer_hash ? answerMatches(answer, found.secret_answer_hash) : false)))

export const described = (name: string, known: Facts): string =>
  [
    `About ${name}, the operator of this instance:`,
    `- Name: ${name}`,
    ...(known.birthdate ? [`- Birthdate: ${known.birthdate}`] : []),
    ...(known.about ? [`- Background: ${known.about}`] : []),
  ].join("\n")
