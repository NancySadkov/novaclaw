import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { CommandList } from "@novaclaw/core/command/list"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { CommandApi, handlerLayer } from "../handler-api"
import { response } from "../location"

export const CommandHandler = handlerLayer(
  HttpApiBuilder.group(CommandApi, "server.command", (handlers) =>
    handlers
      .handle("command.list", () => response(CommandList.list))
      .handle(
        "command.remove",
        Effect.fn(function* (ctx) {
          const store = yield* CommandConfigStore.Service
          yield* store.removeCommand(ctx.params.name)
        }),
      ),
  ),
)
