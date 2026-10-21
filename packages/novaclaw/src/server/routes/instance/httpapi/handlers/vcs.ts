import { Location } from "@novaclaw/core/location"
import { InvalidRequestError } from "@novaclaw/protocol/errors"
import { handlerLayer, VcsApi } from "@novaclaw/server/handler-api"
import { response } from "@novaclaw/server/location"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceRef, WorkspaceRef } from "@/effect/instance-ref"
import { InstanceStore } from "@/project/instance-store"
import { Vcs } from "@/project/vcs"


const withInstance = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const store = yield* InstanceStore.Service
    const location = yield* Location.Service
    const ctx = yield* store.load({ directory: location.directory })
    return yield* effect.pipe(
      Effect.provideService(InstanceRef, ctx),
      Effect.provideService(WorkspaceRef, location.workspaceID),
    )
  })

const vcsFor = <A, E, R>(use: (vcs: Vcs.Interface) => Effect.Effect<A, E, R>) =>
  withInstance(
    Effect.gen(function* () {
      const vcs = yield* Vcs.Service
      return yield* use(vcs)
    }),
  )

export const vcsHandlers = handlerLayer(
  HttpApiBuilder.group(VcsApi, "server.vcs", (handlers) =>
    handlers
      .handle(
        "vcs.get",
        Effect.fn("v2.vcs.get")(function* () {
          return yield* response(
            vcsFor((vcs) =>
              Effect.map(
                Effect.all([vcs.branch(), vcs.defaultBranch()], { concurrency: "unbounded" }),
                ([branch, default_branch]) => ({ branch, default_branch }),
              ),
            ),
          )
        }),
      )
      .handle(
        "vcs.status",
        Effect.fn("v2.vcs.status")(function* () {
          return yield* response(vcsFor((vcs) => vcs.status()))
        }),
      )
      .handle(
        "vcs.diff",
        Effect.fn("v2.vcs.diff")(function* (ctx) {
          return yield* response(vcsFor((vcs) => vcs.diff(ctx.query.mode, { context: ctx.query.context })))
        }),
      )
      .handle(
        "vcs.diffRaw",
        Effect.fn("v2.vcs.diffRaw")(function* () {
          return yield* vcsFor((vcs) => vcs.diffRaw())
        }),
      )
      .handle(
        "vcs.apply",
        Effect.fn("v2.vcs.apply")(function* (ctx) {
          return yield* response(
            vcsFor((vcs) =>
              vcs.apply(ctx.payload).pipe(
                Effect.mapError((error) => new InvalidRequestError({ message: error.message, kind: error.reason })),
              ),
            ),
          )
        }),
      ),
  ),
)
