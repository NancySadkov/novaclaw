import { describe, expect, test } from "bun:test"


const URL_BASE = process.env.NOVACLAW_URL ?? "http://127.0.0.1:4096"
const MODEL = process.env.SMOKE_MODEL ?? "spark-qwen38/qwen3.8-27b"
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
if (skip !== undefined) console.warn(`[agent-pipeline-live] SKIPPED — ${skip}`)

const officer = (id: string, fields: Json) => call("PATCH", "/config", { agents: { [id]: { ...fields, model: MODEL } } })

const chatFor = async (agent: string): Promise<string> => {
  const created = await call("POST", "/api/session", { agent, title: `${agent} pipeline` })
  return String((created["data"] as Json)["id"])
}

const rootsFor = async (agent: string): Promise<ReadonlyArray<Json>> => {
  const rows = rowsOf(await call("GET", "/api/session?limit=200"))
  return rows.filter((r) => r["agent"] === agent && !r["parentID"] && !(r["time"] as Json)?.["archived"])
}

const turn = async (session: string, text: string): Promise<ReadonlyArray<Json>> => {
  const before = rowsOf(await call("GET", `/api/session/${session}/message?limit=80`))
  const mark = Math.max(0, ...before.map((r) => Number(r["seq"] ?? 0)))
  await call("POST", `/api/session/${session}/prompt`, { prompt: { text, files: [], agents: [] } })
  const deadline = Date.now() + TURN_MS
  while (Date.now() < deadline) {
    await Bun.sleep(5_000)
    const all = rowsOf(await call("GET", `/api/session/${session}/message?limit=80`))
    const rows = all.filter((r) => Number(r["seq"] ?? 0) > mark)
    const assistants = rows
      .filter((row) => row["type"] === "assistant")
      .toSorted((a, b) => Number(a["seq"] ?? 0) - Number(b["seq"] ?? 0))
    const finish = assistants.at(-1)?.["finish"]
    if (finish === "stop" || finish === "error") return rows
  }
  throw new Error(`turn did not settle within ${TURN_MS}ms`)
}

const said = (rows: ReadonlyArray<Json>): string =>
  rows
    .filter((r) => r["type"] === "assistant")
    .flatMap((r) => ((r["content"] as Json[]) ?? []).filter((part) => part["type"] === "text"))
    .map((part) => String(part["text"] ?? ""))
    .join("\n")
    .toLowerCase()

const PIPELINE = ["writer", "editor", "publisher", "nova"] as const

describe.skipIf(skip !== undefined)("a manuscript through three officers, reviewed by Nova", () => {
  test(
    "the pipeline runs, and every agent still has exactly ONE session",
    async () => {
      await officer("writer", {
        name: "Wren",
        title: "Staff writer",
        personality: "Writes plainly and briefly. Never pads.",
      })
      await officer("editor", {
        name: "Edda",
        title: "Editor",
        personality: "Approves what is fit to publish and says plainly what is not.",
      })
      await officer("publisher", {
        name: "Pell",
        title: "Publisher",
        personality: "Turns approved text into files people can open.",
      })

      const writer = await chatFor("writer")
      const editor = await chatFor("editor")
      const publisher = await chatFor("publisher")

      const drafted = await turn(
        writer,
        "Write a FOUR-LINE short story titled 'The Lighthouse Keeper'. " +
          "Save it in your own workspace as manuscript.txt. Reply with the absolute path, nothing else.",
      )
      expect(said(drafted)).toContain("manuscript.txt")

      const edited = await turn(
        editor,
        "Wren has drafted a manuscript at their workspace as manuscript.txt. Find and read it. " +
          "If it is fit to publish, write the word APPROVED on the first line of approved.txt in your " +
          "own workspace, followed by the manuscript text. Reply with the absolute path of approved.txt.",
      )
      expect(said(edited)).toContain("approved.txt")

      // `magick -density 150 text:in.txt out.pdf` produces a 74 KB file starting `%PDF-`.
      const published = await turn(
        publisher,
        "Edda approved a manuscript at their workspace as approved.txt. Find it, then convert it to " +
          "a PDF named manuscript.pdf in your own workspace using ImageMagick: " +
          "magick -density 150 text:<approved.txt> <manuscript.pdf>. " +
          "Then confirm the PDF exists and reply with its absolute path.",
      )
      const publishedText = said(published)
      expect(publishedText).toContain("manuscript.pdf")

      const nova = await chatFor("nova")
      const review = await turn(
        nova,
        "Three colleagues just ran a pipeline: Wren wrote a manuscript, Edda approved it, Pell " +
          "published it as a PDF. Review the PIPELINE itself, not the story. Name any problems you " +
          "see and one way it could be done in fewer steps. Be brief.",
      )
      const reviewText = said(review)
      expect(reviewText.length).toBeGreaterThan(80)
      const named = ["wren", "edda", "pell"].filter((who) => reviewText.includes(who)).length
      expect(named).toBeGreaterThanOrEqual(2)

      for (const agent of PIPELINE) {
        const roots = await rootsFor(agent)
        expect({ agent, roots: roots.length }).toEqual({ agent, roots: 1 })
      }
    },
    TURN_MS * 5,
  )
})
