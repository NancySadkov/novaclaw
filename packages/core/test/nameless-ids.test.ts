import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { sql } from "drizzle-orm"
import { Effect } from "effect"
import { NamelessIds } from "@novaclaw/core/agent/nameless-ids"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, AgentConfigStore.node])))

const fixed = (ids: readonly string[]) => {
  let index = 0
  return NamelessIds.renames(ids, () => `agt_${String(index++).padStart(16, "0")}`)
}

describe("which ids are name-shaped", () => {
  test("officers with name ids are renamed; roles and nameless ids keep theirs", () => {
    const map = fixed(["xenia", "nova", "owner", "build", "agt_0123456789abcdef", "daedalus"])
    expect([...map.entries()]).toEqual([
      ["xenia", "agt_0000000000000000"],
      ["ses_xenia", "ses_agt_0000000000000000"],
      ["daedalus", "agt_0000000000000001"],
      ["ses_daedalus", "ses_agt_0000000000000001"],
    ])
  })
})

describe("the new id an old one becomes", () => {
  test("is nameless and the same on every attempt, so an interrupted migration resumes to the same ids", () => {
    expect(NamelessIds.isNameless(NamelessIds.derivedID("xenia"))).toBe(true)
    expect(NamelessIds.derivedID("xenia")).toBe(NamelessIds.derivedID("xenia"))
    expect(NamelessIds.derivedID("xenia")).not.toBe(NamelessIds.derivedID("myron"))
    expect(NamelessIds.derivedID("xenia")).not.toContain("xenia")
    expect(NamelessIds.renames(["xenia"]).get("ses_xenia")).toBe(`ses_${NamelessIds.derivedID("xenia")}`)
  })
})

describe("rewriting stored text", () => {
  const map = fixed(["xenia"])

  test("an id or root session id that is the whole value is replaced", () => {
    expect(NamelessIds.rewriteText("xenia", map)).toBe("agt_0000000000000000")
    expect(NamelessIds.rewriteText("ses_xenia", map)).toBe("ses_agt_0000000000000000")
  })

  test("JSON values and keys are replaced exactly, prose that mentions the name is left alone", () => {
    const stored = JSON.stringify({
      agent: "xenia",
      sender: "xenia",
      participants: ["xenia", "nova"],
      byKey: { ses_xenia: { agent: "xenia" } },
      text: "Xenia said xenia is her old name",
      description: "Xenia, Companion.",
    })
    expect(JSON.parse(NamelessIds.rewriteText(stored, map))).toEqual({
      agent: "agt_0000000000000000",
      sender: "agt_0000000000000000",
      participants: ["agt_0000000000000000", "nova"],
      byKey: { "ses_agt_0000000000000000": { agent: "agt_0000000000000000" } },
      text: "Xenia said xenia is her old name",
      description: "Xenia, Companion.",
    })
  })

  test("unchanged JSON is returned byte for byte, never reformatted", () => {
    const stored = '{ "agent":  "nova" }'
    expect(NamelessIds.rewriteText(stored, map)).toBe(stored)
    expect(NamelessIds.rewriteText("not json about xenia", map)).toBe("not json about xenia")
  })

  test("client state keys built from ids are rewritten only on delimiter boundaries", () => {
    expect(NamelessIds.rewriteText("session:ses_xenia:prompt", map, { tokens: true })).toBe(
      "session:ses_agt_0000000000000000:prompt",
    )
    const tabs = JSON.stringify({ keys: ["agent:sidecar\nxenia"], key: "agent:sidecar\nxeniaX" })
    expect(JSON.parse(NamelessIds.rewriteText(tabs, map, { tokens: true }))).toEqual({
      keys: ["agent:sidecar\nagt_0000000000000000"],
      key: "agent:sidecar\nxeniaX",
    })
    expect(NamelessIds.rewriteText("session:ses_xenia:prompt", map)).toBe("session:ses_xenia:prompt")
  })
})

describe("files keyed by an agent id follow it", () => {
  test("avatar and emotion files move to the new id's key, and a root session scratch folder is renamed", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "nameless-"))
    const avatars = path.join(home, "agent-avatars")
    const scratch = path.join(home, "scratch")
    fs.mkdirSync(avatars, { recursive: true })
    fs.mkdirSync(path.join(scratch, "ses_xenia"), { recursive: true })
    const key = (id: string) => createHash("sha256").update(id).digest("hex")
    fs.writeFileSync(path.join(avatars, `${key("xenia")}.json`), "{}")
    fs.writeFileSync(path.join(avatars, `${key("xenia")}-emotions.zip`), "zip")
    fs.writeFileSync(path.join(avatars, `${key("nova")}.json`), "{}")
    const map = fixed(["xenia"])
    const result = NamelessIds.moveFiles({ dataDirectory: home, scratchRoot: scratch, map })
    const fresh = key("agt_0000000000000000")
    expect(result).toEqual({ moved: 3, held: [] })
    expect(fs.readdirSync(avatars).sort()).toEqual([`${fresh}-emotions.zip`, `${fresh}.json`, `${key("nova")}.json`].sort())
    expect(fs.existsSync(path.join(scratch, "ses_agt_0000000000000000"))).toBe(true)
    fs.rmSync(home, { recursive: true, force: true })
  })
})

describe("the one-time migration", () => {
  it.effect("renames officers everywhere in the database once, and never again", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const store = yield* AgentConfigStore.Service
      yield* store.setLayers("xenia", [{ name: "Elara", superior: "owner" } as never])
      yield* store.setLayers("myron", [{ name: "Myron", superior: "xenia" } as never])
      yield* store.setLayers("sopitis", [{ title: "Engineer", superior: "myron" } as never])
      yield* db.run(sql`DELETE FROM data_migration WHERE name = ${NamelessIds.MARKER}`)
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "nameless-db-"))
      yield* NamelessIds.apply(db, { dataDirectory: () => home, scratchRoot: () => path.join(home, "scratch") })
      const agents = yield* store.agents()
      const ids = Object.keys(agents).sort()
      expect(ids.every((id) => NamelessIds.isNameless(id))).toBe(true)
      const elara = ids.find((id) => AgentConfigStore.fold(agents[id] ?? [])?.name === "Elara")!
      const myron = ids.find((id) => AgentConfigStore.fold(agents[id] ?? [])?.name === "Myron")!
      expect(AgentConfigStore.fold(agents[myron] ?? [])?.superior).toBe(elara)
      expect(AgentConfigStore.fold(agents[elara] ?? [])?.superior).toBe("owner")
      const sopitis = ids.find((id) => AgentConfigStore.fold(agents[id] ?? [])?.name === "Sopitis")
      expect(sopitis).toBeDefined()
      expect(AgentConfigStore.fold(agents[sopitis!] ?? [])?.superior).toBe(myron)
      yield* store.setLayers("lamprias", [{ name: "Lamprias" } as never])
      yield* NamelessIds.apply(db, { dataDirectory: () => home, scratchRoot: () => path.join(home, "scratch") })
      expect(Object.keys(yield* store.agents())).toContain("lamprias")
      fs.rmSync(home, { recursive: true, force: true })
    }),
  )

  it.effect("a run killed part way leaves officers under their old ids, and the next run finishes it consistently", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const store = yield* AgentConfigStore.Service
      yield* store.setLayers("xenia", [{ name: "Elara" } as never])
      yield* db.run(sql`DELETE FROM data_migration WHERE name = ${NamelessIds.MARKER}`)
      yield* db.run(sql`CREATE TABLE probe_reference (agent TEXT, payload TEXT)`)
      yield* db.run(sql`INSERT INTO probe_reference (agent, payload) VALUES ('xenia', '{"sessionID":"ses_xenia"}')`)
      const map = NamelessIds.renames(["xenia"])
      yield* db.run(NamelessIds.rewriteStatement("probe_reference", ["agent", "payload"], map, { from: 0, to: 1_000 }))
      expect(Object.keys(yield* store.agents())).toContain("xenia")
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "nameless-resume-"))
      yield* NamelessIds.apply(db, { dataDirectory: () => home, scratchRoot: () => path.join(home, "scratch") })
      const fresh = NamelessIds.derivedID("xenia")
      expect(Object.keys(yield* store.agents())).toContain(fresh)
      expect(Object.keys(yield* store.agents())).not.toContain("xenia")
      expect(yield* db.all(sql`SELECT agent, payload FROM probe_reference`)).toEqual([
        { agent: fresh, payload: `{"sessionID":"ses_${fresh}"}` },
      ])
      expect(yield* db.all(sql`SELECT * FROM pragma_foreign_keys`)).toEqual([{ foreign_keys: 1 }])
      fs.rmSync(home, { recursive: true, force: true })
    }),
  )
})
