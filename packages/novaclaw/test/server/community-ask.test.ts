import { afterEach, describe, expect, test } from "bun:test"
import { generateKeyPairSync, sign as nodeSign } from "node:crypto"
import { readFileSync } from "node:fs"
import { CommunityAnswer } from "@novaclaw/core/community/answer"
import { CommunityConsent } from "@novaclaw/core/community/consent"
import { CommunitySync } from "@novaclaw/core/community/sync"
import { ConfigProvider, Layer } from "effect"
import { HttpRouter } from "effect/unstable/http"
import { CommunityPeerPaths } from "../../src/server/routes/instance/httpapi/groups/community"
import { HttpApiApp } from "../../src/server/routes/instance/httpapi/server"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"


function app() {
  return HttpRouter.toWebHandler(
    HttpApiApp.routes.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({})))),
    { disableLogger: true },
  ).handler
}

const ask = (handler: ReturnType<typeof app>, directory: string, body: unknown) => {
  const payload = JSON.stringify(body)
  return handler(
    new Request(`http://localhost${CommunityPeerPaths.ask}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-novaclaw-directory": directory,
        "content-length": String(new TextEncoder().encode(payload).length),
      },
      body: payload,
    }),
    HttpApiApp.context,
  )
}

const asker = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  const raw = (publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(12)
  const networkID = `nid_${raw.toString("base64url")}`
  return {
    networkID,
    ask: (question: string, at = Date.now(), to = networkID) => {
      const body = { to, asker: networkID, question, at }
      return {
        ...body,
        signature: nodeSign(null, Buffer.from(CommunityAnswer.askBytes(body)), privateKey).toString("base64url"),
      }
    },
  }
}

const selfID = async (handler: ReturnType<typeof app>, directory: string): Promise<string> => {
  const response = await handler(
    new Request("http://localhost/api/community/identity", { headers: { "x-novaclaw-directory": directory } }),
    HttpApiApp.context,
  )
  return ((await response.json()) as { networkID: string }).networkID
}

describe("what a stranger can make this instance spend", () => {
  const handlerSource = readFileSync(
    new URL("../../src/server/routes/instance/httpapi/handlers/community.ts", import.meta.url),
    "utf8",
  )

  test("🔴 the budget counts a TURN THAT RAN, not an answer that arrived", () => {
    const answering = handlerSource.slice(handlerSource.indexOf('"communityAsk"'))
    const spend = answering.indexOf("answers.spent")
    const stream = answering.indexOf("ReasoningBudget.stream")
    const emptyCheck = answering.indexOf('refuse("no-answer")')
    expect(emptyCheck, "the scan must find the empty-answer refusal").toBeGreaterThan(-1)

    expect(spend, "the handler must record a spend at all").toBeGreaterThan(-1)
    expect(spend, "and it must be recorded BEFORE the model runs").toBeLessThan(stream)
    expect(spend, "not after the check that discards an empty answer").toBeLessThan(emptyCheck)
    expect(
      answering.slice(emptyCheck).indexOf("answers.spent"),
      "and there must be no second spend after it, which would double-count",
    ).toBe(-1)
  })

  test("🔴 the answering TURN is bounded in time, inside the permit", () => {
    const answering = handlerSource.slice(handlerSource.indexOf('"communityAsk"'))
    const permit = answering.indexOf("withPermitsIfAvailable")
    const bound = answering.indexOf("ANSWERING_TURN_MS")
    const closed = answering.indexOf("Option.isNone(answer)")

    expect(bound, "the turn must have a wall-clock bound").toBeGreaterThan(-1)
    expect(bound, "and it must sit inside the permit").toBeGreaterThan(permit)
    expect(bound, "before the permit's result is inspected").toBeLessThan(closed)
  })

  test("🔴 an asker waits LONGER than the answerer works", () => {
    expect(CommunitySync.ANSWER_TIMEOUT_MS).toBeGreaterThan(10_000)
    const turnBound = Number(/const ANSWERING_TURN_MS = ([0-9_]+)/.exec(handlerSource)?.[1]?.replace(/_/g, "") ?? "0")
    expect(turnBound, "the answering turn must be bounded").toBeGreaterThan(0)
    expect(turnBound, "and must end before the asker gives up").toBeLessThan(CommunitySync.ANSWER_TIMEOUT_MS)
  })

  test("⚠️ a turn that never RAN still costs nothing", () => {
    const answering = handlerSource.slice(handlerSource.indexOf('"communityAsk"'))
    const spend = answering.indexOf("answers.spent")
    const busy = answering.indexOf('refuse("busy")')
    expect(busy, "the scan must find the busy refusal").toBeGreaterThan(-1)
    expect(busy, "busy is decided after the spend point").toBeGreaterThan(spend)
    expect(answering).toContain('refuse("unavailable")')
  })
})

describe("asking this instance a question", () => {
  afterEach(() => CommunityConsent.resetGate())
  afterEach(disposeAllInstances)

  test("🔴 a doorman that answers NOTHING is not recorded as trusted", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, community: { consented: true } } })
    const payload = JSON.stringify({ address: "127.0.0.1:1", trust: 5 })
    const response = await app()(
      new Request("http://localhost/api/community/doorman", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-novaclaw-directory": tmp.path,
          "content-length": String(new TextEncoder().encode(payload).length),
        },
        body: payload,
      }),
      HttpApiApp.context,
    )

    expect(response.status).toBe(200)
    const body = (await response.json()) as { found: boolean; networkID?: string }
    expect(body.found).toBe(false)
    expect(body.networkID).toBeUndefined()
  })

  test("🔴 a fresh install's peer door is SHUT, before any of this is reached", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false } })
    const response = await ask(app(), tmp.path, asker().ask("what happened today?"))

    expect(response.status).toBe(503)
  })

  test("🔴 JOINED but not answering: refused, and NAMED", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, community: { consented: true } } })
    const response = await ask(app(), tmp.path, asker().ask("what happened today?"))

    expect(response.status).toBe(200)
    const body = (await response.json()) as { answer?: string; refused?: string }

    expect(body.refused).toBe("not-answering")
    expect(body.answer).toBeUndefined()
  })

  test("🔴 a BLOCKED asker is refused, and cannot tell that it was blocked", async () => {
    const stranger = asker()
    await using tmp = await tmpdir({
      git: true,
      config: { formatter: false, community: { consented: true, answers: { enabled: true } } },
    })
    const handler = app()

    const blocking = await handler(
      new Request(`http://localhost/api/community/contact/${encodeURIComponent(stranger.networkID)}/block`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-novaclaw-directory": tmp.path,
          "content-length": String(new TextEncoder().encode(JSON.stringify({ blocked: true })).length),
        },
        body: JSON.stringify({ blocked: true }),
      }),
      HttpApiApp.context,
    )
    expect(blocking.status, "the fixture must actually block somebody").toBe(200)

    const response = await ask(
      handler,
      tmp.path,
      stranger.ask("what happened today?", Date.now(), await selfID(handler, tmp.path)),
    )
    const body = (await response.json()) as { answer?: string; refused?: string }

    expect(body.answer, "a blocked peer must not be answered").toBeUndefined()
    expect(body.refused).toBe("not-answering")
  })

  test("🔴 an UNSIGNED ask is refused — `asker` is not a field you may simply claim", async () => {
    await using tmp = await tmpdir({
      git: true,
      config: { formatter: false, community: { consented: true, answers: { enabled: true } } },
    })
    const victim = asker().networkID
    const forged = asker().ask("what happened today?")

    const response = await ask(app(), tmp.path, { ...forged, asker: victim })
    const body = (await response.json()) as { refused?: string }
    expect(body.refused).toBe("unsigned")
  })

  test("⚠️ a malformed question is refused by the SCHEMA, before any of it runs", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, community: { consented: true } } })
    const response = await ask(app(), tmp.path, { question: "and who am I?", at: Date.now(), signature: "x" })
    expect(response.status).toBe(400)
  })
})

test("🔴 answering a stranger does not boot a location graph over the user's HOME", () => {
  const source = readFileSync(
    new URL("../../src/server/routes/instance/httpapi/handlers/community.ts", import.meta.url),
    "utf8",
  )
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
  const turn = code.slice(code.indexOf('"communityAsk"'))
  const end = turn.indexOf('"communitySuccessionTell"')
  expect(end, "the boundary handler must follow the answering turn").toBeGreaterThan(0)
  const upToEnd = turn.slice(0, end)
  expect(upToEnd, "the answering turn must not take a location on the process working directory").not.toContain(
    "process.cwd()",
  )
  expect(upToEnd, "it answers from the app-managed scratch root").toContain("Scratch.root()")
})
