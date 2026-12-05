import { AgentV2 } from "@novaclaw/core/agent"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionStore } from "@novaclaw/core/session/store"
import * as OwnerInbox from "@novaclaw/core/session/owner-inbox"
import { Avatar } from "@novaclaw/core/agent/avatar"
import { InvalidRequestError } from "@novaclaw/protocol/errors"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { Scratch } from "@novaclaw/core/scratch"
import { AgentRetire } from "@novaclaw/core/agent/retire"
import { AgentUsage } from "@novaclaw/core/agent/usage"
import { AgentTeamChat } from "@novaclaw/core/agent/team-chat"
import { Coordination } from "@novaclaw/core/coordination"
import { RosterChat } from "@novaclaw/core/session/roster-chat"
import { Database } from "@novaclaw/core/database/database"
import { Diary } from "@novaclaw/core/diary"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { Effect } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { EventV2 } from "@novaclaw/core/event"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { AgentApi, handlerLayer } from "../handler-api"
import { response } from "../location"

export const PROTECTED_AGENT = "protected_agent"

const knownAgent = (agentID: string) =>
  Effect.gen(function* () {
    const known = yield* AgentV2.Service.use((agent) => agent.get(AgentV2.ID.make(agentID)))
    if (known === undefined)
      return yield* Effect.fail(new InvalidRequestError({ kind: "agent_not_found", message: `no such agent: ${agentID}` }))
    return known
  })

export const AgentHandler = handlerLayer(
  HttpApiBuilder.group(AgentApi, "server.agent", (handlers) =>
    handlers
      .handle("agent.reply", (ctx) =>
        Effect.gen(function* () {
          const { db } = yield* Database.Service
          const store = yield* SessionStore.Service
          const sessions = yield* SessionV2.Service
          return yield* response(
            OwnerInbox.reply({ db, store, sessions }, ctx.payload).pipe(
              Effect.mapError((error) => new InvalidRequestError({ message: error.message, kind: "invalid_reply" })),
            ),
          )
        }),
      )
      .handle("agent.list", () =>
        Effect.gen(function* () {
          const roster = yield* AgentV2.Service.use((agent) => agent.all())
          const { db } = yield* Database.Service
          const declared = yield* Coordination.taskMap(
            db,
            roster.map((item) => String(item.id)),
          )
          const byAgent = new Map<string, { readonly title: string; readonly task: string }>(
            [...declared].flatMap(([agent, detail]): Array<[string, { title: string; task: string }]> => {
              const title = Coordination.titleOrDerived(detail)
              return title === undefined ? [] : [[agent, { title, task: detail.task }]]
            }),
          )
          return yield* response(
            Effect.forEach(roster, (item) =>
              Effect.promise(() => Avatar.portrait(String(item.id), item.avatar, item.name)).pipe(
                Effect.map((portrait) => ({
                  ...item,
                  avatar:
                    portrait.kind === "glyph"
                      ? portrait.text
                      : `/api/agent/${encodeURIComponent(String(item.id))}/avatar${
                          portrait.kind === "image" ? `?v=${portrait.hash}` : ""
                        }`,
                  workspace: Scratch.forAgent(String(item.id)),
                  ...(byAgent.has(String(item.id)) ? { currentTask: byAgent.get(String(item.id)) } : {}),
                })),
              ),
            ),
          )
        }),
      )
      .handleRaw("agent.avatar.get", (ctx) =>
        Effect.gen(function* () {
          const portrait = yield* Effect.promise(() =>
            Avatar.portrait(String(ctx.params.agentID), undefined, String(ctx.params.agentID)),
          )
          if (portrait.kind === "glyph") {
            const bytes = Avatar.placeholder(String(ctx.params.agentID), portrait.text)
            return HttpServerResponse.raw(bytes, {
              headers: { "content-type": "image/svg+xml", "cache-control": "no-store" },
            })
          }
          return HttpServerResponse.raw(portrait.bytes, {
            headers: {
              "content-type": portrait.mime,
              "cache-control": portrait.kind === "image" ? "public, max-age=31536000, immutable" : "no-store",
            },
          })
        }),
      )
      .handleRaw("agent.avatar.upload", (ctx) =>
        Effect.gen(function* () {
          if (ctx.params.agentID === AgentV2.NOVA_ID)
            return yield* new InvalidRequestError({
              message: "Nova always uses its star portrait",
              kind: PROTECTED_AGENT,
              field: "agentID",
            })
          const request = yield* HttpServerRequest.HttpServerRequest
          const contentType = request.headers["content-type"]
          const format = Avatar.mime(contentType)
          if (format === undefined)
            return yield* new InvalidRequestError({
              message: "Avatar must be uploaded as PNG, JPEG, GIF or WebP",
              field: "content-type",
            })
          const bytes = new Uint8Array(
            yield* request.arrayBuffer.pipe(
              Effect.mapError(
                (error) =>
                  new InvalidRequestError({
                    message: error instanceof Error ? error.message : String(error),
                    field: "body",
                  }),
              ),
            ),
          )
          if (bytes.byteLength === 0 || bytes.byteLength > Avatar.MAX_BYTES)
            return yield* new InvalidRequestError({
              message: `Avatar must be between 1 byte and ${Avatar.MAX_BYTES} bytes`,
              field: "body",
            })
          const stored = yield* Effect.tryPromise(() => Avatar.write(String(ctx.params.agentID), bytes, format)).pipe(
            Effect.mapError(
              (error) =>
                new InvalidRequestError({
                  message: error instanceof Error ? error.message : String(error),
                  field: "body",
                }),
            ),
          )
          return HttpServerResponse.jsonUnsafe({ hash: stored.hash, mime: stored.mime }, { status: 201 })
        }),
      )
      .handle("agent.avatar.delete", (ctx) =>
        ctx.params.agentID === AgentV2.NOVA_ID
          ? new InvalidRequestError({
              message: "Nova always uses its star portrait",
              kind: PROTECTED_AGENT,
              field: "agentID",
            })
          : Effect.tryPromise(() => Avatar.remove(String(ctx.params.agentID))).pipe(
              Effect.mapError(
                (error) =>
                  new InvalidRequestError({
                    message: error instanceof Error ? error.message : String(error),
                    field: "agentID",
                  }),
              ),
              Effect.asVoid,
            ),
      )
      .handle("agent.diary.export", (ctx) =>
        response(
          Effect.gen(function* () {
            const { db } = yield* Database.Service
            yield* knownAgent(ctx.params.agentID)
            return Diary.exported(yield* Diary.store(db).list(String(ctx.params.agentID)))
          }),
        ),
      )
      .handle("agent.diary.import", (ctx) =>
        response(
          Effect.gen(function* () {
            const { db } = yield* Database.Service
            const known = yield* knownAgent(ctx.params.agentID)
            if (ctx.payload.format !== Diary.FORMAT)
              return yield* Effect.fail(
                new InvalidRequestError({
                  kind: "diary_format",
                  field: "format",
                  message: `not a NovaClaw diary file: expected format ${Diary.FORMAT}`,
                }),
              )
            return yield* Diary.store(db).replace(
              String(ctx.params.agentID),
              ctx.payload,
              Diary.capsOf(known as never),
              Date.now(),
            )
          }),
        ),
      )
      .handle("agent.diary.erase", (ctx) =>
        response(
          Effect.gen(function* () {
            const { db } = yield* Database.Service
            yield* knownAgent(ctx.params.agentID)
            return { erased: yield* Diary.store(db).clear(String(ctx.params.agentID)) }
          }),
        ),
      )
      .handle("agent.usage", (ctx) =>
        response(
          Effect.gen(function* () {
            const { db } = yield* Database.Service
            const since = AgentUsage.minuteOf(Date.now()) - 24 * 60
            return yield* AgentUsage.since(db, { agent: ctx.params.agentID, minute: since })
          }),
        ),
      )
      .handle("agent.chats", (ctx) =>
        response(
          Effect.gen(function* () {
            const { db } = yield* Database.Service
            const known = yield* AgentV2.Service.use((agent) => agent.get(AgentV2.ID.make(ctx.params.agentID)))
            if (known === undefined)
              return yield* Effect.fail(
                new InvalidRequestError({ kind: "agent_not_found", message: `no such agent: ${ctx.params.agentID}` }),
              )
            return yield* RosterChat.allRootsFor(db, ctx.params.agentID)
          }),
        ),
      )
      .handle("agent.chat", (ctx) =>
        response(
          Effect.gen(function* () {
            const { db } = yield* Database.Service
            const known = yield* AgentV2.Service.use((agent) => agent.get(AgentV2.ID.make(ctx.params.agentID)))
            if (known === undefined)
              return yield* Effect.fail(
                new InvalidRequestError({ kind: "agent_not_found", message: `no such agent: ${ctx.params.agentID}` }),
              )
            const chat = yield* RosterChat.chatFor(db, ctx.params.agentID)
            if (!chat)
              return yield* Effect.fail(
                new InvalidRequestError({
                  kind: "agent_chat_not_found",
                  message: `no chat for this agent: ${ctx.params.agentID}`,
                }),
              )
            return { id: chat.id, title: chat.title, directory: chat.directory }
          }),
        ),
      )
      .handle("agent.usageMany", (ctx) =>
        response(
          Effect.gen(function* () {
            const { db } = yield* Database.Service
            const since = AgentUsage.minuteOf(Date.now()) - 24 * 60
            return yield* AgentUsage.sinceMany(db, { agents: ctx.payload.agentIDs, minute: since })
          }),
        ),
      )
      .handle("agent.teamChat", (ctx) =>
        response(
          Effect.gen(function* () {
            const { db } = yield* Database.Service
            const roster = yield* AgentV2.Service.use((agent) => agent.all())
            return yield* AgentTeamChat.list(db, roster, String(ctx.params.agentID), {
              limit: ctx.query.limit,
              before: ctx.query.before,
              after: ctx.query.after,
            })
          }),
        ),
      )
      .handle("agent.coordination", (ctx) =>
        response(
          Effect.gen(function* () {
            const { db } = yield* Database.Service
            const roster = yield* AgentV2.Service.use((agent) => agent.all())
            const officerID = String(ctx.params.agentID)
            const ids = Coordination.teamBoard(roster, new Map(), officerID).map((entry) => entry.agent)
            const tasks = yield* Coordination.taskMap(db, ids)
            return Coordination.teamBoard(roster, tasks, officerID)
          }),
        ),
      )
      .handle(
        "agent.remove",
        Effect.fn(function* (ctx) {
          if (AgentV2.isProtected(ctx.params.agentID))
            return yield* new InvalidRequestError({
              message:
                `"${ctx.params.agentID}" is this instance's governing agent and cannot be removed. ` +
                `Every other agent on the roster can be.`,
              kind: PROTECTED_AGENT,
              field: "agentID",
            })
          const store = yield* AgentConfigStore.Service
          const { db } = yield* Database.Service
          yield* AgentRetire.everything({
            db,
            events: yield* EventV2.Service,
            agent: ctx.params.agentID,
            at: Date.now(),
          })
          yield* AgentConfigStore.retire(store, ctx.params.agentID)
          const fallback = yield* store.getDefault()
          if (fallback === ctx.params.agentID) yield* store.clearDefault()
          yield* ConfigStoreWrite.refreshDomain("agents")
        }),
      ),
  ),
)
