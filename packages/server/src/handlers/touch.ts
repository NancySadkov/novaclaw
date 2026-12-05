import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { Database } from "@novaclaw/core/database/database"
import { TouchKinds } from "@novaclaw/core/visceral/touch-kinds"
import { InvalidRequestError } from "@novaclaw/protocol/errors"
import { TouchApi, handlerLayer } from "../handler-api"

const REFUSALS: Record<TouchKinds.Refusal, string> = {
  invalid_id: "A touch needs a name made of letters or digits.",
  invalid_label: "A touch needs a label.",
  invalid_image: "The picture must be a png, jpeg, webp or gif of at most 128 KB.",
  too_many: "There are already 64 touches of your own; remove one first.",
}

export const TouchHandler = handlerLayer(
  HttpApiBuilder.group(TouchApi, "server.touch", (handlers) =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      return handlers
        .handle("touch.list", () => TouchKinds.list(db).pipe(Effect.map((kinds) => ({ kinds }))))
        .handle("touch.put", (ctx) =>
          TouchKinds.put(db, ctx.params.id, ctx.payload).pipe(
            Effect.flatMap((saved) =>
              typeof saved === "string"
                ? Effect.fail(new InvalidRequestError({ kind: saved, message: REFUSALS[saved] }))
                : Effect.succeed(saved),
            ),
          ),
        )
        .handle("touch.remove", (ctx) => TouchKinds.remove(db, ctx.params.id).pipe(Effect.map((removed) => ({ removed }))))
    }),
  ),
)
