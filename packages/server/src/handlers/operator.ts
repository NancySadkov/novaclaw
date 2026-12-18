import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { Database } from "@novaclaw/core/database/database"
import { Operator } from "@novaclaw/core/operator"
import { AgentV2 } from "@novaclaw/core/agent"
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
        Effect.all([agentConfig.agents(), agentConfig.accountName(), agentConfig.operatorAgent()]).pipe(
          Effect.map(([stored, account, agent]) => ({
            name: AgentConfigStore.operatorName(stored, account),
            agent,
            ...(known.birthdate === undefined ? {} : { birthdate: known.birthdate }),
            ...(known.about === undefined ? {} : { about: known.about }),
            shared: known.shared,
            ...(known.secretQuestion === undefined ? {} : { secretQuestion: known.secretQuestion }),
            hasSecretAnswer: known.hasSecretAnswer,
          })),
        )
      const handOver = (agent: string | undefined) =>
        agent === undefined
          ? Effect.void
          : Effect.gen(function* () {
              if (agent === "owner") return yield* agentConfig.setOperatorAgent(agent)
              const layers = (yield* agentConfig.agents())[agent]
              if (layers === undefined || layers.length === 0)
                return yield* new InvalidRequestError({ kind: "invalid_operator_fact", message: `No colleague is called ${agent}.` })
              if (AgentV2.kindOf(AgentConfigStore.fold(layers)) !== "agent")
                return yield* new InvalidRequestError({
                  kind: "invalid_operator_fact",
                  message: "Only the person or a full agent can be the operator; a plain chat cannot.",
                })
              yield* agentConfig.setOperatorAgent(agent)
            })
      return handlers
        .handle("operator.get", () => Operator.facts(db).pipe(Effect.flatMap(state)))
        .handle("operator.set", (ctx) => {
          const { accountName, agent, ...patch } = ctx.payload
          return handOver(agent).pipe(
            Effect.andThen(Operator.save(db, patch).pipe(Effect.mapError(refused))),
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
