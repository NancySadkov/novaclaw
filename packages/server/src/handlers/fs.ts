import { FileSystem } from "@novaclaw/core/filesystem"
import { Location } from "@novaclaw/core/location"
import { Snapshot } from "@novaclaw/core/snapshot"
import { RelativePath } from "@novaclaw/core/schema"
import { Ticket } from "@novaclaw/core/ticket"
import { ForbiddenError, InvalidRequestError } from "@novaclaw/protocol/errors"
import { fileReadPath } from "@novaclaw/protocol/groups/fs"
import { TICKET_QUERY, TICKET_REQUEST_HEADER, TICKET_REQUEST_HEADER_VALUE } from "@novaclaw/schema/ticket"
import { Effect } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { CorsConfig, isAllowedRequestOrigin } from "../cors"
import { FileSystemApi, handlerLayer } from "../handler-api"
import { response } from "../location"

const ticketLocation = Effect.gen(function* () {
  const location = yield* Location.Service
  return { directory: location.directory as string, workspaceID: location.workspaceID as string | undefined }
})

export const FileSystemHandler = handlerLayer(
  HttpApiBuilder.group(FileSystemApi, "server.fs", (handlers) =>
    Effect.gen(function* () {
      const tickets = yield* Ticket.Service
      const cors = yield* CorsConfig

      return handlers
        .handleRaw("fs.read", (ctx) =>
          Effect.gen(function* () {
            const url = new URL(ctx.request.url, "http://localhost")
            const path = fileReadPath(url)
            if (path === undefined) return HttpServerResponse.empty({ status: 404 })

            const ticket = url.searchParams.get(TICKET_QUERY)
            if (ticket !== null) {
              const valid = isAllowedRequestOrigin(ctx.request.headers.origin, ctx.request.headers.host, cors)
                ? yield* tickets.consume({ kind: "fs.read", path, ...(yield* ticketLocation) }, ticket)
                : false
              if (!valid) return yield* new ForbiddenError({ message: "Invalid or expired file read ticket" })
            }

            const file = yield* (yield* FileSystem.Service).read({ path: RelativePath.make(path) })
            return HttpServerResponse.uint8Array(file.content, { contentType: file.mime })
          }),
        )
        .handle(
          "fs.readToken",
          Effect.fn(function* (ctx) {
            const request = yield* HttpServerRequest.HttpServerRequest
            if (
              request.headers[TICKET_REQUEST_HEADER] !== TICKET_REQUEST_HEADER_VALUE ||
              !isAllowedRequestOrigin(request.headers.origin, request.headers.host, cors)
            )
              return yield* new ForbiddenError({ message: "Invalid file read token request" })
            return yield* response(tickets.issue({ kind: "fs.read", path: ctx.query.path, ...(yield* ticketLocation) }))
          }),
        )
        .handle("fs.snapshotRead", (ctx) =>
          response(
            Effect.gen(function* () {
              const result = yield* (yield* Snapshot.Service)
                .read({
                  snapshot: Snapshot.ID.make(ctx.query.snapshot),
                  path: RelativePath.make(ctx.query.path),
                })
                .pipe(Effect.mapError((error) => new InvalidRequestError({ message: error.message })))
              return {
                type: "binary" as const,
                content: Buffer.from(result.content).toString("base64"),
                encoding: "base64" as const,
                mimeType: result.mime,
              }
            }),
          ),
        )
        .handle("fs.list", (ctx) =>
          response(
            Effect.gen(function* () {
              const fs = yield* FileSystem.Service
              return yield* fs.list(ctx.query)
            }),
          ),
        )
        .handle("fs.find", (ctx) =>
          response(
            Effect.gen(function* () {
              const fs = yield* FileSystem.Service
              return yield* fs.find(ctx.query)
            }),
          ),
        )
    }),
  ),
)
