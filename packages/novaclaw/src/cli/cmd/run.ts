import { AgentV2 } from "@novaclaw/core/agent"
import { FSUtil } from "@novaclaw/core/fs-util"
import { sessionErrorLike, sessionErrorLines } from "@novaclaw/core/session/session-error"
import { incompleteMessage, type IncompleteReason } from "./run/incomplete"
import type { Argv } from "yargs"
import path from "path"
import { pathToFileURL } from "url"
import { open } from "node:fs/promises"
import { Effect } from "effect"
import { UI } from "../ui"
import { effectCmd } from "../effect-cmd"
import { CommandSpec } from "../command-spec"
import { EOL } from "os"
import { Filesystem } from "@/util/filesystem"
import { createNovaclawClient, type NovaclawClient } from "@novaclaw/sdk/v2"
import type { ToolPart } from "./run/types"
import { resolveRunRoot } from "./run/root"
import { FormatError, FormatUnknownError } from "../error"
import { SessionStatusEvent } from "@novaclaw/schema/session-status-event"
import { readerText } from "@novaclaw/core/session/automated-echo"

type ModelInput = string

function pick(value: string | undefined): ModelInput | undefined {
  return value || undefined
}

function resolveRunInput(value?: string, piped?: string): string | undefined {
  if (!value) {
    return piped
  }

  if (!piped) {
    return value
  }

  return value + "\n" + piped
}

const PIPED_INPUT_GRACE_MS = 250

async function readPipedInput(hasMessage: boolean): Promise<string | undefined> {
  if (process.stdin.isTTY) return undefined
  const read = Bun.stdin.text()
  if (!hasMessage) return read
  return Promise.race([
    read,
    new Promise<undefined>((resolve) => {
      const timer = setTimeout(() => resolve(undefined), PIPED_INPUT_GRACE_MS)
      timer.unref?.()
    }),
  ])
}

type FilePart = {
  type: "file"
  url: string
  sourceUrl: string
  filename: string
  mime: string
}

const ATTACH_FILE_MAX_BYTES = 10 * 1024 * 1024

const sniffImageMime = (bytes: Buffer): string | undefined => {
  const starts = (...magic: number[]) => magic.every((byte, index) => bytes[index] === byte)
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png"
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg"
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif"
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp"
  return undefined
}

type Inline = {
  icon: string
  title: string
  description?: string
}

type SessionInfo = {
  id: string
  title?: string
  directory?: string
}

function inline(info: Inline) {
  const suffix = info.description ? UI.Style.TEXT_DIM + ` ${info.description}` + UI.Style.TEXT_NORMAL : ""
  UI.println(UI.Style.TEXT_NORMAL + info.icon, UI.Style.TEXT_NORMAL + info.title + suffix)
}

function block(info: Inline, output?: string) {
  UI.empty()
  inline(info)
  if (!output?.trim()) return
  UI.println(output)
  UI.empty()
}

function formatRunError(error: unknown) {
  return FormatError(error) ?? FormatUnknownError(error)
}

async function tool(part: ToolPart) {
  try {
    const { toolInlineInfo } = await import("./run/tool")
    const next = toolInlineInfo(part)
    if (next.mode === "block") {
      block(next, next.body)
      return
    }

    inline(next)
  } catch {
    inline({
      icon: "\u2699",
      title: part.tool,
    })
  }
}

async function toolError(part: ToolPart) {
  try {
    const { toolInlineInfo } = await import("./run/tool")
    const next = toolInlineInfo(part)
    inline({
      icon: "✗",
      title: `${next.title} failed`,
      ...(next.description && { description: next.description }),
    })
    return
  } catch {
    inline({
      icon: "✗",
      title: `${part.tool} failed`,
    })
  }
}

export const RunCommand = effectCmd({
  ...CommandSpec.run,
  instance: (args) => !args.attach,
  directory: (args) => (args.dir && !args.attach ? path.resolve(process.cwd(), args.dir) : process.cwd()),
  builder: (yargs: Argv) =>
    yargs
      .positional("message", {
        describe: "message to send",
        type: "string",
        array: true,
        default: [],
      })
      .option("command", {
        describe: "the command to run, use message for args",
        type: "string",
      })
      .option("continue", {
        alias: ["c"],
        describe: "continue the last session",
        type: "boolean",
      })
      .option("session", {
        alias: ["s"],
        describe: "session id to continue",
        type: "string",
      })
      .option("fork", {
        describe: "fork the session before continuing (requires --continue or --session)",
        type: "boolean",
      })
      .option("model", {
        type: "string",
        alias: ["m"],
        describe: "model to use in the format of provider/model",
      })
      .option("agent", {
        type: "string",
        describe: "agent to use",
      })
      .option("format", {
        type: "string",
        choices: ["default", "json"],
        default: "default",
        describe: "format: default (formatted) or json (raw JSON events)",
      })
      .option("file", {
        alias: ["f"],
        type: "string",
        array: true,
        describe: "file(s) to attach to message",
      })
      .option("title", {
        type: "string",
        describe: "title for the session (uses truncated prompt if no value provided)",
      })
      .option("attach", {
        type: "string",
        describe: "attach to a running novaclaw server (e.g., http://localhost:4096)",
      })
      .option("password", {
        alias: ["p"],
        type: "string",
        describe: "basic auth password for --attach (defaults to this instance's launch credential)",
      })
      .option("username", {
        alias: ["u"],
        type: "string",
        describe: "basic auth username for --attach (defaults to 'novaclaw')",
      })
      .option("dir", {
        type: "string",
        describe: "directory to run in, path on remote server if attaching",
      })
      .option("variant", {
        type: "string",
        describe: "model variant (requires --model unless running --command)",
      })
      .option("thinking", {
        type: "boolean",
        describe: "show thinking blocks",
      })
      .option("dangerously-skip-permissions", {
        type: "boolean",
        describe: "REMOVED — it cannot work; configure the agent's permissions and use --agent instead",
        default: false,
      }),
  handler: Effect.fn("Cli.run")(function* (args) {
    const { Agent } = yield* Effect.promise(() => import("@/agent/agent"))
    const { RuntimeFlags } = yield* Effect.promise(() => import("@/effect/runtime-flags"))
    const { InstanceRef } = yield* Effect.promise(() => import("@/effect/instance-ref"))
    const { ServerAuth } = yield* Effect.promise(() => import("@/server/auth"))
    const agentSvc = yield* Agent.Service
    const flags = yield* RuntimeFlags.Service
    const localInstance = yield* InstanceRef
    if (args["dangerously-skip-permissions"]) {
      UI.error(
        "--dangerously-skip-permissions has been removed: the consent prompt it answered no longer " +
          "exists, so it silently granted nothing. Grant what this run needs in the agent's " +
          "permission settings and select it with --agent <name>.",
      )
      process.exit(2)
    }
    if (args.variant && !args.model && !args.command) {
      UI.error("--variant requires --model unless --command is used; no model was selected")
      process.exit(2)
    }
    if (!args.attach && (args.password !== undefined || args.username !== undefined)) {
      UI.error("--username and --password apply only with --attach")
      process.exit(2)
    }

    const local = args.attach
      ? undefined
      : yield* Effect.promise(() => import("@/server/routes/instance/httpapi/server")).pipe(
          Effect.flatMap(({ HttpApiApp }) => HttpApiApp.buildWebHandler),
        )
    const captured = yield* Effect.context<never>()
    yield* Effect.promise(async () => {
      const thinking = args.thinking ?? false

      const wallMs = Number(process.env["NOVACLAW_RUN_WALL_MS"]) || 45 * 60 * 1000
      const watchdog = setTimeout(() => {
        UI.error(`run exceeded its wall clock (${Math.round(wallMs / 60000)}m) — exiting`)
        process.exit(124)
      }, wallMs)
      if (typeof watchdog === "object" && "unref" in watchdog) watchdog.unref()

      const words = [...args.message, ...(args["--"] || [])]
      let message = words.join(" ")
      let commandArguments = words.map((arg) => (arg.includes(" ") ? `"${arg.replace(/"/g, '\\"')}"` : arg)).join(" ")

      const RUN_AGENT = AgentV2.DEFAULT_COLLEAGUE_ID
      const root = resolveRunRoot()
      const directory = (() => {
        if (!args.dir) return args.attach ? undefined : root
        if (args.attach) return args.dir

        try {
          process.chdir(path.isAbsolute(args.dir) ? args.dir : path.join(root, args.dir))
          return process.cwd()
        } catch {
          UI.error("Failed to change directory to " + args.dir)
          process.exit(1)
        }
      })()
      const attachHeaders = args.attach
        ? ServerAuth.headers({ password: args.password, username: args.username })
        : undefined
      const attachSDK = (dir?: string) => {
        return createNovaclawClient({
          baseUrl: args.attach!,
          directory: dir,
          headers: attachHeaders,
        })
      }

      const files: FilePart[] = []
      if (args.file) {
        const list = Array.isArray(args.file) ? args.file : [args.file]

        for (const filePath of list) {
          const resolvedPath = path.resolve(args.attach ? root : (directory ?? root), filePath)
          if (!(await Filesystem.exists(resolvedPath))) {
            UI.error(`File not found: ${filePath}`)
            process.exit(1)
          }

          const stat = Filesystem.stat(resolvedPath)
          const isDirectory = stat?.isDirectory() ?? false
          if (args.attach && isDirectory) {
            UI.error(`Cannot attach local directory without a shared filesystem: ${filePath}`)
            process.exit(1)
          }

          const content = await (async () => {
            if (isDirectory) return
            const handle = await open(resolvedPath, "r")
            try {
              const opened = await handle.stat()
              if (!opened.isFile() || Number(opened.size) > ATTACH_FILE_MAX_BYTES) {
                UI.error(`Cannot attach local file larger than 10 MiB or a special file: ${filePath}`)
                process.exit(1)
              }
              if (opened.size === 0) return Buffer.alloc(0)
              const buffer = Buffer.alloc(Number(opened.size))
              let offset = 0
              while (offset < buffer.length) {
                const read = await handle.read(buffer, offset, buffer.length - offset, offset)
                if (read.bytesRead === 0) break
                offset += read.bytesRead
              }
              return buffer.subarray(0, offset)
            } finally {
              await handle.close()
            }
          })()
          const detected = await FSUtil.mimeType(resolvedPath)
          const text = content?.toString("utf8")
          const mime = isDirectory
            ? "application/x-directory"
            : ((content && sniffImageMime(content)) ??
              (content && text !== undefined && Buffer.from(text, "utf8").equals(content) ? "text/plain" : detected))

          files.push({
            type: "file",
            url: content ? `data:${mime};base64,${content.toString("base64")}` : pathToFileURL(resolvedPath).href,
            sourceUrl: pathToFileURL(resolvedPath).href,
            filename: path.basename(resolvedPath),
            mime,
          })
        }
      }

      const piped = await readPipedInput(message.trim().length > 0)
      message = resolveRunInput(message, piped) ?? ""
      commandArguments = resolveRunInput(commandArguments, piped) ?? ""

      if (message.trim().length === 0 && !args.command) {
        UI.error("You must provide a message or a command")
        process.exit(1)
      }

      if (args.fork && !args.continue && !args.session) {
        UI.error("--fork requires --continue or --session")
        process.exit(1)
      }

      function title() {
        if (args.title === undefined) return
        if (args.title !== "") return args.title
        return message.slice(0, 50) + (message.length > 50 ? "..." : "")
      }

      async function session(sdk: NovaclawClient, requestedAgent: string | undefined): Promise<SessionInfo | undefined> {
        if (args.session) {
          const current = await sdk.v2.session
            .get({
              sessionID: args.session,
            })
            .catch(() => undefined)

          if (!current?.data?.data) {
            UI.error("Session not found")
            process.exit(1)
          }

          if (args.fork) {
            const forked = await sdk.v2.session.fork({
              sessionID: args.session,
            })
            const id = forked.data?.data?.id
            if (!id) {
              return
            }

            return {
              id,
              title: forked.data?.data?.title ?? current.data.data.title,
              directory: forked.data?.data?.location.directory ?? current.data.data.location.directory,
            }
          }

          return {
            id: current.data.data.id,
            title: current.data.data.title,
            directory: current.data.data.location.directory,
          }
        }

        const base = args.continue
          ? (await sdk.v2.session.list()).data?.data?.find((item) => !item.parentID)
          : undefined

        if (base && args.fork) {
          const forked = await sdk.v2.session.fork({
            sessionID: base.id,
          })
          const id = forked.data?.data?.id
          if (!id) {
            return
          }

          return {
            id,
            title: forked.data?.data?.title ?? base.title,
            directory: forked.data?.data?.location.directory ?? base.location.directory,
          }
        }

        if (base) {
          return {
            id: base.id,
            title: base.title,
            directory: base.location.directory,
          }
        }

        const name = title()
        const where = { directory: (directory ?? root) as never }
        const owner = requestedAgent ?? RUN_AGENT
        const parent = await sdk.v2.session.create({ agent: owner, location: where })
        const parentID = parent.data?.data?.id
        const result = await sdk.v2.session.create({ title: name, agent: owner, parentID, location: where })
        const id = result.data?.data?.id
        if (!id) {
          return
        }

        return {
          id,
          title: result.data?.data?.title ?? name,
          directory: result.data?.data?.location.directory,
        }
      }

      async function current(sdk: NovaclawClient): Promise<string> {
        if (!args.attach) {
          return directory ?? root
        }

        const next = await sdk.path
          .get()
          .then((x) => x.data?.directory)
          .catch(() => undefined)
        if (next) {
          return next
        }

        UI.error("Failed to resolve remote directory")
        process.exit(1)
      }

      async function localAgent(): Promise<string | undefined> {
        if (!args.agent) return undefined
        const name = args.agent

        const entry = await Effect.runPromise(
          agentSvc.get(name).pipe(Effect.provideService(InstanceRef, localInstance), Effect.provide(captured)),
        )
        if (!entry) {
          UI.error(`could not run as agent "${name}": no agent by that name`)
          process.exit(1)
        }
        if (entry.mode === "subagent") {
          UI.error(`could not run as agent "${name}": it is a subagent, not a primary agent`)
          process.exit(1)
        }
        if (AgentV2.POSTURE_IDS.has(name)) {
          UI.error(
            `could not run as agent "${name}": that agent is retired. A run belongs to a colleague - ` +
              `name one with --agent, or omit it to run as ${AgentV2.DEFAULT_COLLEAGUE_ID}.`,
          )
          process.exit(1)
        }
        return name
      }

      async function attachAgent(sdk: NovaclawClient): Promise<string | undefined> {
        if (!args.agent) return undefined
        const name = args.agent

        const modes = await sdk.app
          .agents(undefined, { throwOnError: true })
          .then((x) => x.data ?? [])
          .catch(() => undefined)

        if (!modes) {
          UI.error(`could not run as agent "${name}": failed to list agents from ${args.attach}`)
          process.exit(1)
        }

        const agent = modes.find((a) => a.name === name)
        if (!agent) {
          UI.error(`could not run as agent "${name}": no agent by that name`)
          process.exit(1)
        }

        if (agent.mode === "subagent") {
          UI.error(`could not run as agent "${name}": it is a subagent, not a primary agent`)
          process.exit(1)
        }
        if (AgentV2.POSTURE_IDS.has(name)) {
          UI.error(
            `could not run as agent "${name}": that agent is retired. A run belongs to a colleague - ` +
              `name one with --agent, or omit it to run as ${AgentV2.DEFAULT_COLLEAGUE_ID}.`,
          )
          process.exit(1)
        }

        return name
      }

      async function pickAgent(sdk: NovaclawClient) {
        if (!args.agent) return undefined
        if (args.attach) {
          return attachAgent(sdk)
        }

        return localAgent()
      }

      let agentChoice: Promise<string | undefined> | undefined
      const chosenAgent = (sdk: NovaclawClient) => (agentChoice ??= pickAgent(sdk))

      async function execute(sdk: NovaclawClient, rebind: (dir: string) => NovaclawClient) {
        const agent = await chosenAgent(sdk)
        const sess = await session(sdk, agent)
        if (!sess?.id) {
          UI.error("Session not found")
          process.exit(1)
        }
        const sessionID = sess.id

        function emit(type: string, data: Record<string, unknown>) {
          if (args.format === "json") {
            process.stdout.write(
              JSON.stringify({
                type,
                timestamp: Date.now(),
                sessionID,
                ...data,
              }) + EOL,
            )
            return true
          }
          return false
        }

        let settled = false
        let incomplete: IncompleteReason = "stream-ended"

        async function loop(
          client: NovaclawClient,
          events: Awaited<ReturnType<typeof sdk.v2.event.subscribe>>,
          directory: string,
        ) {
          const toggles = new Map<string, boolean>()
          const calls = new Map<string, { tool: string; input: Record<string, unknown> }>()
          let error: string | undefined

          const flatten = (content: ReadonlyArray<{ type: string; text?: string }> | undefined) =>
            (content ?? [])
              .filter((item) => item.type === "text")
              .map((item) => item.text ?? "")
              .join("")

          const toolPart = (input: {
            callID: string
            state: Record<string, unknown> & { status: string }
          }): ToolPart => {
            const entry = calls.get(input.callID)
            const name = entry?.tool ?? "unknown"
            return {
              type: "tool",
              id: input.callID,
              callID: input.callID,
              sessionID,
              tool: name,
              state: {
                input: entry?.input ?? {},
                title: name,
                ...input.state,
              },
            } as unknown as ToolPart
          }

          const fail = (message: string, raw: unknown) => {
            error = error ? error + EOL + message : message
            if (emit("error", { error: raw })) return
            UI.error(message)
          }

          const errorText = (err: unknown) => sessionErrorLines(sessionErrorLike(err)).join(EOL + "  ")

          for await (const event of events.stream) {
            if (process.env["NOVACLAW_RUN_DEBUG_EVENTS"]) console.error("EVT", event.type)
            if (event.type === "server.instance.disposed") {
              if (event.data.directory === directory) incomplete = "disposed"
              continue
            }
            const scoped = (event as { data?: { sessionID?: string } }).data
            if (scoped?.sessionID !== sessionID) continue

            if (event.type === "session.next.step.started") {
              if (emit("step_start", { step: { agent: event.data.agent, model: event.data.model } })) {
                continue
              }
              if (args.format !== "json" && toggles.get("start") !== true) {
                UI.empty()
                UI.println(`> ${event.data.agent} · ${event.data.model.id}`)
                UI.empty()
                toggles.set("start", true)
              }
            }

            if (event.type === "session.next.step.ended") {
              const { timestamp: _t, sessionID: _s, assistantMessageID: _m, ...step } = event.data
              if (emit("step_finish", { step })) continue
            }

            if (event.type === "session.next.tool.called") {
              calls.set(event.data.callID, {
                tool: event.data.tool,
                input: event.data.input,
              })
              if (event.data.tool === "task" && args.format !== "json") {
                if (toggles.get(event.data.callID) === true) continue
                await tool(toolPart({ callID: event.data.callID, state: { status: "running" } }))
                toggles.set(event.data.callID, true)
              }
            }

            if (event.type === "session.next.tool.success") {
              const output = flatten(event.data.content)
              if (
                emit("tool_use", {
                  tool: calls.get(event.data.callID)?.tool ?? "unknown",
                  callID: event.data.callID,
                  input: calls.get(event.data.callID)?.input ?? {},
                  output,
                  structured: event.data.structured,
                })
              ) {
                continue
              }
              await tool(
                toolPart({
                  callID: event.data.callID,
                  state: { status: "completed", output, metadata: event.data.structured },
                }),
              )
            }

            if (event.type === "session.next.tool.failed") {
              const message = errorText(event.data.error)
              if (
                emit("tool_use", {
                  tool: calls.get(event.data.callID)?.tool ?? "unknown",
                  callID: event.data.callID,
                  input: calls.get(event.data.callID)?.input ?? {},
                  error: event.data.error,
                })
              ) {
                continue
              }
              await toolError(toolPart({ callID: event.data.callID, state: { status: "error", error: message } }))
              UI.error(message)
            }

            if (event.type === "session.next.text.ended") {
              if (emit("text", { text: event.data.text })) continue
              const text = readerText(event.data.text).trim()
              if (!text) continue
              if (!process.stdout.isTTY) {
                process.stdout.write(text + EOL)
                continue
              }
              UI.empty()
              UI.println(text)
              UI.empty()
            }

            if (event.type === "session.next.reasoning.ended" && thinking) {
              if (emit("reasoning", { text: event.data.text })) continue
              const text = event.data.text.trim()
              if (!text) continue
              const line = `Thinking: ${text}`
              if (process.stdout.isTTY) {
                UI.empty()
                UI.println(`${UI.Style.TEXT_DIM}\u001b[3m${line}\u001b[0m${UI.Style.TEXT_NORMAL}`)
                UI.empty()
                continue
              }
              process.stdout.write(line + EOL)
            }

            if (event.type === "session.next.step.failed") {
              fail(errorText(event.data.error), event.data.error)
            }

            if (event.type === "session.next.synthetic") {
              const text = event.data.text.trim()
              if (text) fail(text, { message: text })
            }

            if (event.type === "session.status" && SessionStatusEvent.settled(event.data.status)) {
              settled = true
              break
            }
          }
          return error
        }
        const cwd = args.dir
          ? (directory ?? root)
          : args.attach
            ? (sess.directory ?? (await current(sdk)))
            : (sess.directory ?? directory ?? root)
        const client = rebind(cwd)

        const events = await client.v2.event.subscribe()
        const completed = loop(client, events, cwd).catch((e) => {
          console.error(e)
          process.exitCode = 1
        })
        async function finish() {
          const error = await completed
          if (error) process.exitCode = 1
          // 🔴 The stream ended without our turn settling — see `settled` above. Treating that as
          // success is how an attached run exited 0 in ~2.7 s having sent nothing to the model.
          // Say so and fail, rather than reporting a turn that never happened.
          else if (!settled) {
            UI.error(incompleteMessage(incomplete))
            process.exitCode = 1
          }
        }

        if (args.command) {
          const result = await client.v2.session.command({
            sessionID,
            agent,
            model: args.model,
            command: args.command,
            arguments: commandArguments,
            variant: args.variant,
          })
          if (result.error) {
            if (!emit("error", { error: result.error })) UI.error(formatRunError(result.error))
            if (!process.exitCode) process.exitCode = 1
            return
          }
          await finish()
          return
        }

        const model = pick(args.model)
        if (model) {
          const [providerID, ...restModel] = model.split("/")
          const modelID = restModel.join("/")
          if (!providerID || !modelID) {
            UI.error(`could not run with model "${model}": expected "providerID/modelID"`)
            process.exit(1)
          }
          const switched = await client.v2.session
            .switchModel({
              sessionID,
              model: { providerID, id: modelID, ...(args.variant ? { variant: args.variant } : {}) },
            })
            .catch((error: unknown) => ({ error }))
          if (switched && "error" in switched && switched.error) {
            UI.error(`could not run with model "${model}": ${String(switched.error)}`)
            process.exit(1)
          }
        }
        if (agent) {
          const switched = await client.v2.session.switchAgent({ sessionID, agent }).catch((error: unknown) => ({
            error,
          }))
          if (switched && "error" in switched && switched.error) {
            UI.println(
              UI.Style.TEXT_DANGER_BOLD + "✗",
              UI.Style.TEXT_NORMAL,
              `could not run as agent "${agent}": ${String(switched.error)}`,
            )
            process.exit(1)
          }
        }
        const result = await client.v2.session.prompt({
          sessionID,
          prompt: {
            text: message,
            ...(files.length > 0
              ? { files: files.map((file) => ({ uri: file.url, sourceUri: file.sourceUrl, name: file.filename })) }
              : {}),
          },
        })
        if (result.error) {
          if (!emit("error", { error: result.error })) UI.error(formatRunError(result.error))
          if (!process.exitCode) process.exitCode = 1
          return
        }
        await finish()
        return
      }

      if (args.attach) {
        const sdk = attachSDK(directory)
        await execute(sdk, attachSDK)
      } else {
        if (!local) throw new Error("Local run started without its in-process HTTP handler")
        const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init)
          const headers = new Headers(request.headers)
          const auth = ServerAuth.header()
          if (auth) headers.set("Authorization", auth)
          return local.handler(new Request(request, { headers }))
        }) as typeof globalThis.fetch
        const localClient = (dir?: string) =>
          createNovaclawClient({ baseUrl: "http://novaclaw.internal", fetch: fetchFn, directory: dir })
        await execute(localClient(directory), localClient)
      }

      await new Promise<void>((resolve) => process.stdout.write("", () => resolve()))
    })
    if (local) yield* local.dispose
    process.exit(process.exitCode ?? 0)
  }),
})
