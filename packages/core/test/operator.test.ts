import { describe, expect, test } from "bun:test"
import { Effect, Exit } from "effect"
import { Operator } from "@novaclaw/core/operator"
import { systemName } from "@novaclaw/core/operator/system"
import { Database } from "@novaclaw/core/database/database"
import { InstanceOperatorTable } from "@novaclaw/core/operator/operator.sql"
import { testEffect } from "./lib/effect"

const it = testEffect(Database.layerFromPath(":memory:"))

describe("the operator is named, never called a user", () => {
  test("the name is the owner colleague's, else the fallback, else User", () => {
    expect(Operator.nameIn([{ id: "nova", name: "Nova" }, { id: "owner", name: "Nancy" }], () => "Fallback")).toBe("Nancy")
    expect(Operator.nameIn([{ id: "owner", name: "  nancy " }], () => "Fallback")).toBe("Nancy")
    expect(Operator.nameIn([{ id: "owner", name: " " }], () => "Fallback")).toBe("Fallback")
    expect(Operator.nameIn([])).toBe("User")
    expect(Operator.ownerName(undefined)).toBe("User")
    expect(systemName().length).toBeGreaterThan(0)
  })

  test("an entered name wins, then the client account's full name, and the login name only when neither exists", () => {
    const login = () => "Svc-novaclaw"
    expect(Operator.chosen({ entered: "Nancy", account: "Ada Lovelace" }, login)).toBe("Nancy")
    expect(Operator.chosen({ entered: "  ", account: "ada Lovelace" }, login)).toBe("Ada Lovelace")
    expect(Operator.chosen({ account: " " }, login)).toBe("Svc-novaclaw")
    expect(Operator.chosen({}, login)).toBe("Svc-novaclaw")
    expect(Operator.asName(undefined)).toBeUndefined()
    expect(Operator.FALLBACK_NAME).toBe("User")
  })

  test("a birthdate is a real past day written as yyyy-mm-dd", () => {
    const now = Date.UTC(2026, 10, 24)
    expect(Operator.isBirthdate("1985-04-02", now)).toBe(true)
    expect(Operator.isBirthdate("1985-02-30", now)).toBe(false)
    expect(Operator.isBirthdate("2027-01-01", now)).toBe(false)
    expect(Operator.isBirthdate("02.04.1985", now)).toBe(false)
  })

  it.effect("facts are saved, cleared with an empty value, and a bad birthdate is refused with a reason", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      expect(yield* Operator.facts(db)).toEqual({ shared: true, hasSecretAnswer: false })
      yield* Operator.save(db, { birthdate: "1985-04-02", about: "  builds robots  " })
      expect(yield* Operator.facts(db)).toEqual({
        birthdate: "1985-04-02",
        about: "builds robots",
        shared: true,
        hasSecretAnswer: false,
      })
      yield* Operator.save(db, { about: "", shared: false })
      expect(yield* Operator.facts(db)).toEqual({ birthdate: "1985-04-02", shared: false, hasSecretAnswer: false })
      const refused = yield* Effect.flip(Operator.save(db, { birthdate: "next tuesday" }))
      expect(refused.message).toContain("yyyy-mm-dd")
    }),
  )

  it.effect("🔴 saving nothing changes nothing instead of failing", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      expect(yield* Operator.save(db, {})).toEqual({ shared: true, hasSecretAnswer: false })
      yield* Operator.save(db, { about: "kept" })
      expect(yield* Operator.save(db, {})).toEqual({ about: "kept", shared: true, hasSecretAnswer: false })
    }),
  )

  it.effect("the secret answer is kept only as a salted hash and matches without case or extra spaces", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const set = yield* Operator.setSecret(db, "Name of my first cat?", "Mister  Whiskers")
      expect(set).toMatchObject({ secretQuestion: "Name of my first cat?", hasSecretAnswer: true })
      expect(JSON.stringify(set)).not.toMatch(/whiskers/i)
      const stored = yield* db.select().from(InstanceOperatorTable).get().pipe(Effect.orDie)
      expect(stored?.secret_answer_hash).toStartWith("scrypt$")
      expect(stored?.secret_answer_hash).not.toMatch(/whiskers/i)
      expect(yield* Operator.verify(db, " mister whiskers ")).toBe(true)
      expect(yield* Operator.verify(db, "Mister Mittens")).toBe(false)
      const again = yield* Operator.setSecret(db, "Name of my first cat?", "Mister Whiskers")
      expect(again.hasSecretAnswer).toBe(true)
      const second = yield* db.select().from(InstanceOperatorTable).get().pipe(Effect.orDie)
      expect(second?.secret_answer_hash).not.toBe(stored?.secret_answer_hash)
      expect(Exit.isFailure(yield* Effect.exit(Operator.setSecret(db, "Q?", "   ")))).toBe(true)
      expect(yield* Operator.clearSecret(db)).toEqual({ shared: true, hasSecretAnswer: false })
      expect(yield* Operator.verify(db, "mister whiskers")).toBe(false)
    }),
  )

  test("the profile text names the operator and leaves out what is not set", () => {
    expect(Operator.described("Nancy", { shared: true, hasSecretAnswer: true, birthdate: "1985-04-02" })).toBe(
      "About Nancy, the operator of this instance:\n- Name: Nancy\n- Birthdate: 1985-04-02",
    )
  })
})
