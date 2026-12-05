import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { Database } from "@novaclaw/core/database/database"
import { Operator } from "@novaclaw/core/operator"
import { InvalidRequestError } from "@novaclaw/protocol/errors"
import { OperatorApi, handlerLayer } from "../handler-api"

const refused = (error: Operator.InvalidOperatorFact) =>
  new InvalidRequestError({ kind: "invalid_operator_fact", message: error.message })

export const OperatorHandler = handlerLayer(
  HttpApiBuilder.group(OperatorApi, "server.operator", (handlers) =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const agentConfig = yield* AgentConfigStore.Service
      const state = (known: Operator.Facts) =>
        Effect.all([agentConfig.agents(), agentConfig.accountName()]).pipe(
          Effect.map(([stored, account]) => ({
            name: AgentConfigStore.operatorName(stored, account),
            ...(known.birthdate === undefined ? {} : { birthdate: known.birthdate }),
            ...(known.about === undefined ? {} : { about: known.about }),
            shared: known.shared,
            ...(known.secretQuestion === undefined ? {} : { secretQuestion: known.secretQuestion }),
            hasSecretAnswer: known.hasSecretAnswer,
          })),
        )
      return handlers
        .handle("operator.get", () => Operator.facts(db).pipe(Effect.flatMap(state)))
        .handle("operator.set", (ctx) => {
          const { accountName, ...patch } = ctx.payload
          return Operator.save(db, patch).pipe(
            Effect.mapError(refused),
            Effect.tap(() =>
              accountName === undefined
                ? Effect.void
                : agentConfig.setAccountName(accountName ?? undefined).pipe(Effect.andThen(ConfigStoreWrite.refreshDomain("agents"))),
            ),
            Effect.flatMap(state),
          )
        })
        .handle("operator.secret.set", (ctx) =>
          Operator.setSecret(db, ctx.payload.question, ctx.payload.answer).pipe(
            Effect.mapError(refused),
            Effect.flatMap(state),
          ),
        )
        .handle("operator.secret.clear", () => Operator.clearSecret(db).pipe(Effect.flatMap(state)))
    }),
  ),
)
