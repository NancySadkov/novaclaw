import { Directory } from "@novaclaw/core/util/directory"
import { SessionMessage } from "@novaclaw/core/session/message"
import { SessionV2 } from "@novaclaw/core/session"
import { NamedError } from "@novaclaw/core/util/error"
import { FSUtil } from "@novaclaw/core/fs-util"
import { Effect, Schema } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { MessageApi, handlerLayer } from "../handler-api"
import { InvalidCursorError, InvalidRequestError, SessionNotFoundError, UnknownError } from "@novaclaw/protocol/errors"
import * as nodeFs from "node:fs/promises"
import * as nodePath from "node:path"
import { SessionMarkdown } from "../session-markdown"
import { Log } from "@novaclaw/schema/log"

const DefaultMessagesLimit = 50

const Cursor = Schema.Struct({
  id: SessionMessage.ID,
  order: Schema.Union([Schema.Literal("asc"), Schema.Literal("desc")]),
  direction: Schema.Union([Schema.Literal("previous"), Schema.Literal("next")]),
})

const decodeCursor = Schema.decodeUnknownSync(Cursor)

const cursor = {
  encode(message: SessionMessage.Message, order: "asc" | "desc", direction: "previous" | "next") {
    return Buffer.from(JSON.stringify({ id: message.id, order, direction })).toString("base64url")
  },
  decode(input: string) {
    return decodeCursor(JSON.parse(Buffer.from(input, "base64url").toString("utf8")))
  },
}

export const MessageHandler = handlerLayer(
  HttpApiBuilder.group(MessageApi, "server.message", (handlers) =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service

      const collectAll = Effect.fn(function* (sessionID: string) {
        const all: SessionMessage.Message[] = []
        let cursorRef: { id: SessionMessage.ID; direction: "next" } | undefined
        for (let page = 0; page < 500; page += 1) {
          const batch = yield* session.messages({
            sessionID: sessionID as never,
            limit: 200,
            ...(cursorRef ? { cursor: cursorRef } : { order: "asc" as const }),
          })
          all.push(...batch)
          if (batch.length < 200) break
          const last = batch[batch.length - 1]
          if (!last) break
          cursorRef = { id: last.id, direction: "next" }
        }
        return all
      })

      return handlers
        .handle(
          "session.exportMarkdown",
          Effect.fn(function* (ctx) {
            const info = yield* session.get(ctx.params.sessionID).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
                ),
              ),
            )
            const messages = yield* collectAll(ctx.params.sessionID).pipe(
              Effect.catchCause((cause) => Effect.fail(new UnknownError({ message: String(cause) }))),
            )
            const rendered = SessionMarkdown.render(messages, {
              sessionID: ctx.params.sessionID,
              ...(info.title ? { title: info.title } : {}),
              ...(info.location?.directory ? { directory: info.location.directory } : {}),
              exportedAt: Date.now(),
            })
            const suggested = SessionMarkdown.filename({
              sessionID: ctx.params.sessionID,
              ...(info.title ? { title: info.title } : {}),
            })
            const requested = ctx.payload.filename?.trim()
            const chosen = requested ? nodePath.basename(requested) || suggested : suggested

            const root = info.location?.directory
            if (root === undefined)
              return yield* new InvalidRequestError({
                message: "This session has no project folder, so there is nowhere inside it to export to",
              })
            const into = ctx.payload.directory?.trim()
            if (into !== undefined && into !== "" && nodePath.isAbsolute(into))
              return yield* new InvalidRequestError({
                message: "The export folder is relative to this session's project folder, not an absolute path",
              })
            const folder = nodePath.resolve(root, into === undefined || into === "" ? "." : into)
            if (!FSUtil.contains(root, folder) || !FSUtil.containsCanonical(root, folder))
              return yield* new InvalidRequestError({
                message: "That export folder is outside this session's project folder",
              })

            const name = chosen.endsWith(".md") ? chosen : `${chosen}.md`
            const target = yield* Effect.tryPromise({
              try: async () => {
                await Directory.ensure(folder)
                const base = name.slice(0, -".md".length)
                for (let attempt = 0; ; attempt++) {
                  const candidate = nodePath.join(folder, attempt === 0 ? name : `${base} (${attempt + 1}).md`)
                  try {
                    await nodeFs.writeFile(candidate, rendered.markdown, { encoding: "utf8", flag: "wx" })
                    return candidate
                  } catch (error) {
                    if ((error as { code?: string })?.code !== "EEXIST" || attempt >= 200) throw error
                  }
                }
              },
              catch: (error) =>
                new InvalidRequestError({
                  message: `Could not write the export to ${folder}: ${
                    error instanceof Error ? error.message : String(error)
                  }`,
                }),
            })
            return { path: target, messageCount: rendered.messageCount, running: rendered.running }
          }),
        )
        .handle(
          "session.messages",
          Effect.fn(function* (ctx) {
            if (ctx.query.cursor && ctx.query.order !== undefined)
              return yield* new InvalidCursorError({ message: "Cursor cannot be combined with order" })
            const decoded = yield* Effect.try({
              try: () => (ctx.query.cursor ? cursor.decode(ctx.query.cursor) : undefined),
              catch: () => new InvalidCursorError({ message: "Invalid cursor" }),
            })
            const order = decoded?.order ?? ctx.query.order ?? "desc"
            const messages = yield* session
              .messages({
                sessionID: ctx.params.sessionID,
                limit: ctx.query.limit ?? DefaultMessagesLimit,
                order,
                cursor: decoded ? { id: decoded.id, direction: decoded.direction } : undefined,
              })
              .pipe(
                Effect.catchTag("Session.NotFoundError", (error) =>
                  Effect.fail(
                    new SessionNotFoundError({
                      sessionID: error.sessionID,
                      message: `Session not found: ${error.sessionID}`,
                    }),
                  ),
                ),
                Effect.catchTag("Session.MessageDecodeError", (error) => {
                  const ref = `err_${crypto.randomUUID().slice(0, 8)}`
                  return Log.event("session.message.decode.failed", {
                    "session.ref": ref,
                    "session.id": error.sessionID,
                    "session.message": error.messageID,
                  }).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new UnknownError({
                          message: NamedError.internalMessage(
                            ref,
                            "NovaClaw could not read one saved message in this chat.",
                          ),
                          ref,
                        }),
                      ),
                    ),
                  )
                }),
              )
            const first = messages[0]
            const last = messages.at(-1)
            return {
              data: messages,
              cursor: {
                previous: first ? cursor.encode(first, order, "previous") : undefined,
                next: last ? cursor.encode(last, order, "next") : undefined,
              },
            }
          }),
        )
    }),
  ),
)
