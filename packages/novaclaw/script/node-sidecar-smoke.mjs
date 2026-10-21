
import { pathToFileURL } from "node:url"
import path from "node:path"

const DEADLINE_MS = Number(process.env.NOVACLAW_SMOKE_TIMEOUT_MS ?? 90_000)
const deadline = setTimeout(() => {
  console.error(
    `node-sidecar-smoke: TIMED OUT after ${DEADLINE_MS} ms — the bundle never finished serving. This ` +
      "does not prove the artifact is bad; the step wedged. Retry, and if it repeats, run " +
      "`node script/node-sidecar-smoke.mjs ./dist/node/node.js` directly to see where it stops.",
  )
  process.exit(3)
}, DEADLINE_MS)
deadline.unref?.()

const bundle = process.argv[2]
if (!bundle) {
  console.error("node-sidecar-smoke: pass the bundle path")
  process.exit(2)
}

const { Server } = await import(pathToFileURL(path.resolve(bundle)).href)

const password = `smoke-${Math.random().toString(36).slice(2)}`
const listener = await Server.listen({
  port: 0,
  hostname: "127.0.0.1",
  username: "novaclaw",
  password,
  cors: ["nc://renderer"],
})
const port = listener.port ?? listener.address?.port
const auth = "Basic " + Buffer.from(`novaclaw:${password}`).toString("base64")

const paths = [
  ...(process.env.NOVACLAW_SMOKE_POISON_PATH ? [process.env.NOVACLAW_SMOKE_POISON_PATH] : []),
  "/global/health",
  "/global/config",
  "/api/capability",
  "/api/agent",
  "/config",
  "/agent",
]

let failures = 0
for (const path of paths) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { authorization: auth } })
    if (response.status >= 500) {
      failures += 1
      console.error(`node-sidecar-smoke: ${path} answered ${response.status}`)
      console.error((await response.text()).slice(0, 400))
    }
  } catch (error) {
    failures += 1
    console.error(`node-sidecar-smoke: ${path} threw — ${error?.stack ?? error}`)
  }
}

try {
  const rosterResponse = await fetch(`http://127.0.0.1:${port}/api/agent`, { headers: { authorization: auth } })
  const rosterBody = await rosterResponse.json()
  const roster = Array.isArray(rosterBody) ? rosterBody : rosterBody?.data
  const daedalus = Array.isArray(roster) ? roster.find((agent) => agent?.id === "daedalus") : undefined
  if (typeof daedalus?.avatar !== "string" || !daedalus.avatar.startsWith("/api/agent/daedalus/avatar?v=")) {
    throw new Error("the roster did not publish Daedalus's versioned server-owned portrait route")
  }
  const portraitResponse = await fetch(`http://127.0.0.1:${port}${daedalus.avatar}`, {
    headers: { authorization: auth },
  })
  const portrait = new Uint8Array(await portraitResponse.arrayBuffer())
  if (
    !portraitResponse.ok ||
    portraitResponse.headers.get("content-type") !== "image/webp" ||
    portrait.length < 4 ||
    String.fromCharCode(...portrait.slice(0, 4)) !== "RIFF"
  ) {
    throw new Error(
      `portrait route returned ${portraitResponse.status} ${portraitResponse.headers.get("content-type")}`,
    )
  }

  const fallbackResponse = await fetch(`http://127.0.0.1:${port}/api/agent/portrait-smoke-missing/avatar`, {
    headers: { authorization: auth },
  })
  const fallbackBytes = new Uint8Array(await fallbackResponse.arrayBuffer())
  const fallbackType = fallbackResponse.headers.get("content-type")
  const pooled =
    fallbackType === "image/webp" &&
    fallbackBytes.length >= 12 &&
    String.fromCharCode(...fallbackBytes.slice(0, 4)) === "RIFF"
  const glyph = fallbackType === "image/svg+xml" && new TextDecoder().decode(fallbackBytes).startsWith("<svg ")
  if (!fallbackResponse.ok || (!pooled && !glyph)) {
    throw new Error(`portrait fallback returned ${fallbackResponse.status} ${fallbackType}`)
  }
} catch (error) {
  failures += 1
  console.error(`node-sidecar-smoke: shipped portrait failed — ${error?.stack ?? error}`)
}

await listener.stop?.(true).catch?.(() => undefined)

if (failures > 0) {
  console.error(`node-sidecar-smoke: ${failures} endpoint(s) failed — the sidecar bundle is broken`)
  process.exit(1)
}
console.log(`node-sidecar-smoke: ${paths.length + 1} endpoints OK`)
process.exit(0)
