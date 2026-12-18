import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { InvalidRequestError } from "../errors"

export const OperatorState = Schema.Struct({
  name: Schema.String,
  agent: Schema.String,
  birthdate: Schema.optional(Schema.String),
  about: Schema.optional(Schema.String),
  shared: Schema.Boolean,
  secretQuestion: Schema.optional(Schema.String),
  hasSecretAnswer: Schema.Boolean,
})

export const OperatorGroup = HttpApiGroup.make("server.operator")
  .add(
    HttpApiEndpoint.get("operator.get", "/api/operator", {
      success: OperatorState,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.operator.get",
        summary: "The instance's operator",
        description:
          "Who runs this instance: the name colleagues call them by, and what they chose to share. The name is the " +
          "one the operator entered; without one, the full name on the account of the desktop client on this " +
          "computer; then the server's login name; then User. The secret answer is never returned, only whether one is set.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.put("operator.set", "/api/operator", {
      payload: Schema.Struct({
        birthdate: Schema.optional(Schema.NullOr(Schema.String)),
        about: Schema.optional(Schema.NullOr(Schema.String)),
        shared: Schema.optional(Schema.Boolean),
        accountName: Schema.optional(Schema.NullOr(Schema.String)),
        agent: Schema.optional(Schema.String),
      }),
      success: OperatorState,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.operator.set",
        summary: "Change what the operator shares",
        description:
          "Sets the birthdate (yyyy-mm-dd), the about text, and whether colleagues may read them with the profile " +
          "tool. An empty or null value clears a fact. accountName is the full name on the operating-system account " +
          "of the desktop client running on this server's computer, reported by that client; it names the operator only " +
          "until they enter a name. Rename the operator through the owner colleague's config. agent hands the operator " +
          "status to that colleague, or back to owner, the person; there is one operator per instance. The operator " +
          "may write straight into any colleague's chat, as the person does, instead of asking through the chain of command.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.put("operator.secret.set", "/api/operator/secret", {
      payload: Schema.Struct({ question: Schema.String, answer: Schema.String }),
      success: OperatorState,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.operator.secret.set",
        summary: "Set the operator's secret question",
        description:
          "Stores the question and a salted hash of the answer, compared without case or extra spaces. The answer " +
          "is never stored, returned or shown to a model.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.delete("operator.secret.clear", "/api/operator/secret", {
      success: OperatorState,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.operator.secret.clear",
        summary: "Remove the operator's secret question",
        description: "Forgets the secret question and its answer.",
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "operator",
      description: "The person who runs this instance: name, birthdate, about, secret question.",
    }),
  )
