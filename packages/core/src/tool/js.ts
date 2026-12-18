export * as JsTool from "./js"

import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { HostExec } from "../host-exec"
import { makeLocationNode } from "../effect/app-node"
import { Offline } from "../offline"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"
import { runJs, JS_TIMEOUT_MS } from "./js-run"
import { Database } from "../database/database"
import { InstanceClock } from "../instance-clock"
import { VisceralJavaScript } from "../visceral/javascript"
import { Access } from "../access"

export const name = "js"

export const Input = Schema.Struct({
  code: Schema.String.annotate({
    description: "JavaScript; returns final expression value and console.log output",
  }),
})

export const Output = Schema.Struct({
  ok: Schema.Boolean,
  result: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  timedOut: Schema.optional(Schema.Boolean),
  logs: Schema.Array(Schema.String),
})
type ModelOutput = typeof Output.Encoded

export const toModelOutput = (output: ModelOutput): string => {
  const lines: string[] = []
  if (output.logs.length > 0) lines.push(output.logs.join("\n"))
  lines.push(output.ok ? `=> ${output.result ?? "undefined"}` : `Error: ${output.error ?? "unknown error"}`)
  return lines.join("\n")
}

const preview = (code: string) => {
  const flat = code.replace(/\s+/g, " ").trim()
  return flat.length > 120 ? `${flat.slice(0, 120)}…` : flat
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const offline = yield* Offline.Service
    const { db } = yield* Database.Service
    const access = yield* Access.Service

    yield* tools
      .register({
        [name]: Tool.make({
          sideEffect: "external-unknown",
          description:
            "JavaScript for exact math (BigInt, decimal.js `Decimal`), current time (`new Date()`), small algorithms and data files; never compute in head. " +
            "Files: `fs.readFileSync/writeFileSync/appendFileSync/existsSync/readdirSync/mkdirSync` (text, utf8) and `require('./x.json')`, " +
            "paths relative to your project folder, only where your read and write tools may go. " +
            "No network, process or other modules: use `bash` (python or node). Fresh process per call; promises not awaited; 5 s timeout",
          input: Input,
          output: Output,
          toModelOutput: ({ output }) => [{ type: "text", text: toModelOutput(output) }],
          execute: (input, context) =>
            Effect.gen(function* () {
              const env = HostExec.childEnv({ consent: "none", egress: offline.egressEnv() }).vars
              const prelude = VisceralJavaScript.clockPrelude(yield* InstanceClock.offset(db))
              const files = yield* access.folders(context.sessionID, context.agent).pipe(
                Effect.map((open) => ({ directory: open.directory, full: open.full, roots: [...open.roots], doors: [...open.doors] })),
                Effect.catchCause(() => Effect.succeed(undefined)),
              )
              return yield* Effect.promise((signal) =>
                runJs(prelude + input.code, { timeoutMs: JS_TIMEOUT_MS, env, signal, ...(files === undefined ? {} : { files }) }),
              )
            }).pipe(
              Effect.mapError(Tool.absorb((error) => (error instanceof Error ? error.message : String(error)))),
            ),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/js",
  layer,
  deps: [ToolRegistry.node, Offline.node, Database.node, Access.node],
})
