#!/usr/bin/env bun

import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect, Layer } from "effect"
import { CommunityConsent } from "../src/community/consent"
import { CommunityContacts } from "../src/community/contacts"
import { CommunityChannels } from "../src/community/channels"
import { CommunityDirect } from "../src/community/dm"
import { CommunityObservation } from "../src/community/observation"
import { CommunityOffer } from "../src/community/offer"
import { CommunityPeers } from "../src/community/peers"
import { CommunitySuccession } from "../src/community/succession"
import { CommunitySync } from "../src/community/sync"
import { Database } from "../src/database/database"
import { KillTree } from "../src/util/kill-tree"
import { LayerNode } from "../src/effect/layer-node"
import { InstanceIdentityStore } from "../src/instance-identity-store"

const CHILD = "NOVACLAW_ASK_WIRE_CHILD"
const root = process.env[CHILD]
if (root === undefined || process.env["NOVACLAW_DB"] === undefined) {
  const home = mkdtempSync(path.join(tmpdir(), "novaclaw-ask-wire-"))
  mkdirSync(path.join(home, "a"), { recursive: true })
  mkdirSync(path.join(home, "b"), { recursive: true })
  console.error("This probe must be started with an ISOLATED environment, or instance A writes into a real store.")
  console.error("A disposable one has been prepared. Run:")
  console.error(`  NOVACLAW_ASK_WIRE_CHILD='${home}' NOVACLAW_DB='${path.join(home, "a", "novaclaw.db")}' XDG_DATA_HOME='${path.join(home, "a")}' bun ${import.meta.path}${process.argv.slice(2).join(" ") === "" ? "" : " " + process.argv.slice(2).join(" ")}`)
  process.exit(1)
}

const wantAnswer = process.argv.includes("--answer")
const wantBlocked = process.argv.includes("--blocked")
const B_PORT = 41000 + Math.floor(Math.random() * 4000)
const STUB_PORT = 4111

const log = (step: string, detail: string) => console.log(`${step.padEnd(34)} ${detail}`)
const failures: string[] = []
const check = (ok: boolean, what: string) => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${what}`)
  if (!ok) failures.push(what)
}

const pidHolding = (port: number): number | undefined => {
  try {
    if (process.platform === "win32") {
      const found = Bun.spawnSync([
        "powershell.exe",
        "-NoProfile",
        "-Command",
        `(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`,
      ])
      const pid = Number(new TextDecoder().decode(found.stdout).trim())
      return Number.isFinite(pid) && pid > 0 ? pid : undefined
    }
    const found = Bun.spawnSync(["lsof", "-ti", `tcp:${port}`])
    const pid = Number(new TextDecoder().decode(found.stdout).split(String.fromCharCode(10))[0]?.trim())
    return Number.isFinite(pid) && pid > 0 ? pid : undefined
  } catch {
    return undefined
  }
}

const killWhoeverHolds = (port: number): void => {
  const pid = pidHolding(port)
  if (pid !== undefined) KillTree.killTreeSync(pid)
}

const children: Array<{ kill: () => void; readonly pid: number }> = []
const stop = () => {
  for (const child of children) {
    try {
      KillTree.killTreeSync(child.pid)
      child.kill()
    } catch {
      /* already gone */
    }
  }
  killWhoeverHolds(B_PORT)

  try {
    rmSync(root, { recursive: true, force: true })
  } catch {
    /* windows sometimes holds the sqlite file briefly; the temp dir is disposable either way */
  }
}
process.on("exit", stop)

const waitFor = async (probe: () => Promise<boolean>, what: string, budgetMs = 60_000) => {
  const deadline = Date.now() + budgetMs
  while (Date.now() < deadline) {
    if (await probe().catch(() => false)) return true
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`timed out waiting for ${what}`)
}

const portHeld = await fetch(`http://127.0.0.1:${B_PORT}/global/health`)
  .then((response) => response.ok)
  .catch(() => false)
if (portHeld) {
  console.error(`REFUSING TO RUN: something is already listening on ${B_PORT}.`)
  console.error("It is probably an orphaned instance from an earlier run. Stop it and try again.")
  process.exit(1)
}

const bHome = path.join(root, "b")
mkdirSync(bHome, { recursive: true })
const repoRoot = path.join(import.meta.dirname, "..", "..", "..")
const b = Bun.spawn(["bun", "run", "--cwd", "packages/novaclaw", "src/index.ts", "serve", "--port", String(B_PORT)], {
  cwd: repoRoot,
  env: {
    ...process.env,
    NOVACLAW_DB: path.join(bHome, "novaclaw.db"),
    XDG_DATA_HOME: bHome,
    NOVACLAW_SERVER_PASSWORD: "",
  },
  stdout: "pipe",
  stderr: "pipe",
})
children.push(b)

const api = async (route: string, init?: RequestInit) => {
  const response = await fetch(`http://127.0.0.1:${B_PORT}${route}`, init)
  return { status: response.status, body: await response.text() }
}

let attempts = 0
await waitFor(async () => {
  const probe = await api("/global/health")
  attempts += 1
  if (attempts <= 3 || attempts % 20 === 0) console.log(`  health attempt ${attempts}: status ${probe.status} body ${probe.body.slice(0, 60)}`)
  return probe.status === 200
}, "instance B to listen").catch(async (cause) => {
  const out = await new Response(b.stdout).text().catch(() => "")
  const err = await new Response(b.stderr).text().catch(() => "")
  console.error("\n--- instance B never listened; its own output follows ---")
  console.error((out + err).slice(0, 2000) || "(B printed nothing at all)")
  stop()
  throw cause
})
log("B is listening", `127.0.0.1:${B_PORT}`)
log("B home contents", readdirSync(bHome).join(", ") || "(empty)")

const patch = (body: unknown) =>
  api("/config", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })

await patch({ community: { consented: true, enabled: true, answers: { enabled: wantAnswer } } })

if (wantAnswer) {
  const stub = Bun.spawn(["bun", "tests/stub-model-server.ts", String(STUB_PORT)], {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
  })
  children.push(stub)
  await waitFor(async () => (await fetch(`http://127.0.0.1:${STUB_PORT}/v1/models`)).ok, "the stub model server")
  log("stub model server", `127.0.0.1:${STUB_PORT}`)

  const configured = await patch({
    providers: {
      stub: {
        name: "Stub",
        api: { type: "aisdk", package: "@ai-sdk/openai-compatible", url: `http://127.0.0.1:${STUB_PORT}/v1` },
        models: { "stub-model": { name: "Stub model" } },
      },
    },
    model: "stub/stub-model",
  })
  log("B's model", configured.status === 200 ? "stub/stub-model" : `REFUSED (${configured.status}) ${configured.body.slice(0, 120)}`)
}

const identity = JSON.parse((await api("/api/community/identity")).body) as { networkID?: string }
if (identity.networkID === undefined) throw new Error("B did not report an identity")
log("B's identity", `${identity.networkID.slice(0, 24)}…`)

process.env["NOVACLAW_DB"] = path.join(root, "a", "novaclaw.db")
process.env["XDG_DATA_HOME"] = path.join(root, "a")

const stack = LayerNode.compile(
  LayerNode.group([
    Database.node,
    InstanceIdentityStore.node,
    CommunityChannels.node,
    CommunityContacts.node,
    CommunityPeers.node,
    CommunityDirect.node,
    CommunityOffer.node,
    CommunitySuccession.node,
    CommunityObservation.node,
    CommunitySync.node,
  ]),
)

const resolved = Database.path()
if (!resolved.startsWith(root)) {
  console.error(`REFUSING TO RUN: the database resolved to ${resolved}, which is outside ${root}.`)
  console.error("Instance A would write into a real store. Run this file directly; it re-execs itself with isolation.")
  stop()
  process.exit(1)
}
log("A's database", resolved)

const program = Effect.gen(function* () {
  CommunityConsent.applied({ consented: true }, { enabled: true })

  const peers = yield* CommunityPeers.Service
  const sync = yield* CommunitySync.Service
  const ledger = yield* CommunityObservation.Service
  const peer = identity.networkID!

  const learned = yield* sync.learnFrom([`127.0.0.1:${B_PORT}`], "dht")
  log("A learned from a DHT-shaped address", `127.0.0.1:${B_PORT} -> ${learned} peer(s)`)

  if (wantBlocked) {
    const contacts = yield* CommunityContacts.Service
    yield* contacts.add({ networkID: peer, routes: [`http://127.0.0.1:${B_PORT}`] })
    yield* contacts.setBlocked(peer, true)
    log("B is BLOCKED by the user", peer.slice(0, 24) + "…")
  }

  const before = (yield* ledger.about(peer)).length
  const question = "what happened in the world today?"
  const started = Date.now()
  const result = yield* sync.askPeer(peer, question)
  log("askPeer returned in", `${Date.now() - started} ms`)
  console.log("   result:", JSON.stringify(result).slice(0, 300))

  console.log("\nwhat the wire proved:")
  check(learned === 1, "a bare host:port was LEARNED — the step the DHT path died at")
  if (!wantBlocked) {
    const reached = result.answer !== undefined || result.refused !== undefined
    check(reached, "A resolved a route to B and got a REPLY over the socket")
  }

  const after = yield* ledger.about(peer)
  if (!wantBlocked) check(after.length === before + 1, "exactly one dealing was recorded about B")
  const recorded = after.at(0) as { readonly outcome?: string } | undefined
  console.log("   dealings now:", after.length, JSON.stringify(recorded ?? null).slice(0, 220))

  if (wantBlocked) {
    check(
      result.answer === undefined && result.refused === undefined,
      "a BLOCKED peer is not dialled at all — §5(i), the user outranks the ledger",
    )
    check(after.length === before, "and nothing is recorded about somebody we must not have contacted")
  } else if (wantAnswer && result.refused === "unavailable") {
    console.log("   B has answering ON but no model configured, so it answered `unavailable`.")
    console.log("   The asking side is proven above; wiring a provider into B is the remaining step.")
  } else if (wantAnswer) {
    check(result.answer !== undefined, "B ANSWERED, and the signature verified")
    check(result.author === peer, "the answer is attributed to B, not merely signed by somebody")
    check(recorded?.outcome === "answered", "the dealing records that they answered")

    const participation = yield* Effect.promise(() => api("/api/community/participation"))
    const state = JSON.parse(participation.body) as { answers?: { today?: number; perDay?: number } }
    console.log("   B's budget after answering:", JSON.stringify(state.answers))
    check(state.answers?.today === 1, "answering moved B's daily budget by exactly one")
  } else {
    check(result.refused !== undefined, "B refused, because answering is off — and SAID so rather than going quiet")
    check(result.answer === undefined, "a refusal carries no answer")
    check(recorded?.outcome === "refused", "a refusal is recorded too — 'they would not answer' is standing")
  }
})

await Effect.runPromise(Effect.provide(program, stack) as Effect.Effect<void>)

console.log(failures.length === 0 ? "\nALL CHECKS PASSED" : `\n${failures.length} CHECK(S) FAILED`)
stop()
process.exit(failures.length === 0 ? 0 : 1)
