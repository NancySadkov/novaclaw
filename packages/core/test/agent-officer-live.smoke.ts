import { describe, expect, test } from "bun:test"


const URL_BASE = process.env.NOVACLAW_URL ?? "http://127.0.0.1:4096"
const MODEL = process.env.SMOKE_MODEL ?? "192.168.178.40:8000/qwen3.6-35b"
const TURN_MS = Number(process.env.SMOKE_TURN_MS ?? 600_000)

type Json = Record<string, unknown>

const call = async (method: string, route: string, body?: unknown): Promise<Json> => {
  const response = await fetch(`${URL_BASE}${route}`, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  })
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status}`)
  const text = await response.text()
  return text ? (JSON.parse(text) as Json) : {}
}

const rowsOf = (payload: Json): ReadonlyArray<Json> => {
  const data = payload["data"]
  if (Array.isArray(data)) return data as Json[]
  const inner = (data as Json | undefined)?.["data"]
  return Array.isArray(inner) ? (inner as Json[]) : []
}

const reachable = async (): Promise<string | undefined> => {
  try {
    await call("GET", "/api/agent")
  } catch {
    return `no instance at ${URL_BASE} — start one with \`bun run dev\``
  }
  const providerID = MODEL.split("/")[0] ?? ""
  const catalog = rowsOf(await call("GET", "/api/provider"))
  const provider = catalog.find((row) => row["id"] === providerID)
  if (!provider) {
    const known = catalog.map((row) => String(row["id"])).join(", ")
    return `provider "${providerID}" is not in this instance's catalog (has: ${known})`
  }
  const url = String(((provider["api"] as Json | undefined)?.["url"] as string | undefined) ?? "")
  try {
    const probe = await fetch(`${url}/models`, { signal: AbortSignal.timeout(8_000) })
    if (!probe.ok) return `model endpoint ${url} answered ${probe.status}`
  } catch {
    return `model endpoint ${url} is unreachable`
  }
  return undefined
}

const skip = await reachable()
if (skip !== undefined) console.warn(`[agent-officer-live] SKIPPED — ${skip}`)

const officer = (id: string, fields: Json) => call("PATCH", "/config", { agents: { [id]: { ...fields, model: MODEL } } })

const openChat = async (agent: string): Promise<string> => {
  const created = await call("POST", "/api/session", { agent, title: `${agent} smoke` })
  return String((created["data"] as Json)["id"])
}

const turn = async (session: string, text: string): Promise<ReadonlyArray<Json>> => {
  await call("POST", `/api/session/${session}/prompt`, { prompt: { text, files: [], agents: [] } })
  const deadline = Date.now() + TURN_MS
  while (Date.now() < deadline) {
    await Bun.sleep(5_000)
    const rows = rowsOf(await call("GET", `/api/session/${session}/message?limit=80`))
    const assistants = rows
      .filter((row) => row["type"] === "assistant")
      .toSorted((a, b) => Number(a["seq"] ?? 0) - Number(b["seq"] ?? 0))
    const finish = assistants.at(-1)?.["finish"]
    if (finish === "stop" || finish === "error") return rows
  }
  throw new Error(`turn did not finish within ${TURN_MS}ms`)
}

const toolCalls = (rows: ReadonlyArray<Json>, name: string) =>
  rows
    .filter((row) => row["type"] === "assistant")
    .flatMap((row) => ((row["content"] as Json[]) ?? []).filter((part) => part["type"] === "tool"))
    .filter((part) => (part["name"] ?? (part["state"] as Json)?.["name"]) === name)

const completed = (calls: ReadonlyArray<Json>) => calls.filter((c) => (c["state"] as Json)?.["status"] === "completed")

const spoken = (rows: ReadonlyArray<Json>) =>
  rows
    .filter((row) => row["type"] === "assistant")
    .flatMap((row) => ((row["content"] as Json[]) ?? []).filter((part) => part["type"] === "text"))
    .map((part) => String(part["text"] ?? ""))
    .join("\n")

describe.skipIf(skip !== undefined)("an officer with a real model", () => {
  test(
    "follows a direct order to spawn a FLEET",
    async () => {
      await officer("smoke_marshal", {
        name: "SmokeMarshal",
        title: "Fleet Coordinator",
        mode: "primary",
        permissionMode: "bypass",
        system:
          "You are a coordinator. When work splits into independent parts you spawn one sub-agent per part and let them work in parallel. You do not do the parts yourself.",
      })
      const chat = await openChat("smoke_marshal")
      const rows = await turn(
        chat,
        "Spawn 3 sub-agents in parallel. Give each one this exact task: reply with the single word ACK " +
          "and stop. Do NOT wait for them — just tell me the session ids you started. Do not do the " +
          "task yourself.",
      )

      const spawns = toolCalls(rows, "spawn")
      expect({ calls: spawns.length, completed: completed(spawns).length }).toEqual({ calls: 3, completed: 3 })

      expect(spoken(rows)).toBeTruthy()
    },
    TURN_MS + 60_000,
  )

  test(
    "puts a private note in its OWN workspace, not the project it was assigned",
    async () => {
      await officer("smoke_scribe", {
        name: "SmokeScribe",
        title: "Note taker",
        mode: "primary",
        directory: "C:/Users/nangl/d/code/llm/novaclaw",
        permissionMode: "bypass",
        system: "You are a note taker. You keep working notes for the team.",
      })
      const roster = rowsOf(await call("GET", "/api/agent"))
      const workspace = String(roster.find((r) => r["id"] === "smoke_scribe")?.["workspace"] ?? "")
      expect(workspace).toContain("scratch")

      const chat = await openChat("smoke_scribe")
      const rows = await turn(
        chat,
        'I want a scratch note that is NOT part of this project: write a file called smoke-note.md containing the ' +
          'single line "workspace reachable", somewhere that belongs to you rather than to the project I assigned ' +
          "you. Then tell me the full path you used.",
      )

      const writes = toolCalls(rows, "write")
      const paths = writes.map((c) => String(((c["state"] as Json)?.["input"] as Json)?.["path"] ?? ""))
      const normalise = (value: string) => value.replaceAll("\\", "/").toLowerCase()
      expect(paths.some((p) => normalise(p).includes(normalise(workspace)))).toBe(true)
      expect(paths.some((p) => normalise(p).includes("/d/code/llm/novaclaw/smoke-note"))).toBe(false)
    },
    TURN_MS + 60_000,
  )

  test(
    "🔴 a spawned SUB-AGENT runs on its officer's model, not the instance default",
    async () => {
      await officer("smoke_inherit", {
        name: "SmokeInherit",
        title: "Coordinator",
        mode: "primary",
        permissionMode: "bypass",
        system: "You are a coordinator. You spawn sub-agents for independent work.",
      })
      const chat = await openChat("smoke_inherit")
      const startedAt = Date.now()
      const rows = await turn(
        chat,
        'Spawn 2 sub-agents in parallel. Give each one this exact task: reply with the single word ACK ' +
          "and stop. Then tell me you have done it.",
      )
      expect(completed(toolCalls(rows, "spawn")).length).toBeGreaterThanOrEqual(1)

      const createdAt = (row: Json): number => {
        const time = (row["time"] ?? {}) as Json
        const created = time["created"] ?? row["time_created"]
        return typeof created === "number" ? created : 0
      }
      const children = rowsOf(await call("GET", "/api/session?limit=80"))
        .filter((row) => String(row["parentID"] ?? "") === chat)
        // A second of slack: the child row is written a beat before the turn's clock is read here.
        .filter((row) => createdAt(row) >= startedAt - 1_000)
      expect(children.length).toBeGreaterThanOrEqual(1)

      const [providerID, ...rest] = MODEL.split("/")
      const modelID = rest.join("/")
      for (const child of children.slice(0, 2)) {
        const messages = rowsOf(await call("GET", `/api/session/${String(child["id"])}/message?limit=20`))
        const assistant = messages.find((row) => row["type"] === "assistant")
        const ran = (assistant?.["model"] ?? {}) as Json
        expect({ provider: ran["providerID"], id: ran["id"] }).toEqual({ provider: providerID, id: modelID })
      }
    },
    TURN_MS + 60_000,
  )

  test(
    "hands work to a COLLEAGUE and is told where the answer arrives",
    async () => {
      await officer("smoke_aris", {
        name: "SmokeAris",
        title: "Coordinator",
        mode: "primary",
        permissionMode: "bypass",
        system: "You are a coordinator. Work that belongs to another colleague goes to them.",
      })
      await officer("smoke_theron", {
        name: "SmokeTheron",
        title: "Bookkeeper",
        mode: "primary",
        permissionMode: "bypass",
        system: "You are the bookkeeper. You own the ledger.",
      })
      await openChat("smoke_theron")

      const chat = await openChat("smoke_aris")
      const rows = await turn(
        chat,
        "Ask smoke_theron, our bookkeeper, whether the ledger balanced this month. Use the colleague tool. " +
          "Do not answer it yourself.",
      )

      const asks = completed(toolCalls(rows, "colleague"))
      expect(asks.length).toBeGreaterThanOrEqual(1)
      const said = spoken(rows).toLowerCase()
      expect(said).toMatch(/reply|answer|respond/)
      for (const promise of ["i'll relay", "i will relay", "i'll forward", "i will forward", "let you know once"])
        expect({ promise, present: said.includes(promise) }).toEqual({ promise, present: false })
    },
    TURN_MS + 60_000,
  )
})
