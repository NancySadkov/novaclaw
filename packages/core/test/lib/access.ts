import { Effect, Layer } from "effect"
import { Access } from "@novaclaw/core/access"

export const projectFolders = (full = false): Effect.Effect<Access.Folders> =>
  Effect.sync(() => ({ directory: process.cwd(), full, folders: [process.cwd()], roots: [process.cwd()], doors: [] }))

export const allowAll = Layer.succeed(
  Access.Service,
  Access.Service.of({ check: () => Effect.void, fullAccess: () => Effect.succeed(true), folders: () => projectFolders(true) }),
)

export const recording = () => {
  const checks: Access.Request[] = []
  const state = { allow: true, fullAccess: false }
  const layer = Layer.succeed(
    Access.Service,
    Access.Service.of({
      check: (request) =>
        Effect.sync(() => {
          checks.push(request)
        }).pipe(
          Effect.andThen(
            state.allow
              ? Effect.void
              : Effect.fail(
                  new Access.DeniedError({
                    need: request.need,
                    subjects: request.subjects,
                    reason: request.need === "privileged" ? "full-access-required" : "outside-folders",
                    folders: ["/project"],
                  }),
                ),
          ),
        ),
      fullAccess: () => Effect.sync(() => state.fullAccess),
      folders: () => projectFolders(state.fullAccess),
    }),
  )
  const reset = () => {
    checks.length = 0
    state.allow = true
    state.fullAccess = false
  }
  return { layer, checks, state, reset }
}
