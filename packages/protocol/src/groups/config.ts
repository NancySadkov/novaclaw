import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { InvalidRequestError } from "../errors"


export const ConfigPath = Schema.Array(Schema.String).annotate({
  identifier: "ConfigPath",
  description:
    'One config location, one segment per level — e.g. ["mcp","servers","filesystem"] or ' +
    '["providers","spark-holo","models","holo3.1"]. Segments are NOT dot-joined: config ids ' +
    "routinely contain dots and slashes.",
})

export const ConfigRemoveRequest = Schema.Struct({
  paths: Schema.Array(ConfigPath).annotate({
    description: "The paths to remove. Applied all-or-nothing: if any one names nothing, none are removed.",
  }),
}).annotate({ identifier: "ConfigRemoveRequest" })

export const ConfigRemoveResult = Schema.Struct({
  removed: Schema.Array(ConfigPath).annotate({ description: "The paths that were removed." }),
  cleared: Schema.Array(Schema.String).annotate({
    description:
      "Default refs cleared because they pointed at something removed (`model`, `default_agent`). A " +
      "dangling default reads as configured and resolves to nothing, so it is pruned with its target.",
  }),
}).annotate({ identifier: "ConfigRemoveResult" })

export const ConfigGroup = HttpApiGroup.make("server.config")
  .add(
    HttpApiEndpoint.post("config.remove", "/api/config/remove", {
      payload: ConfigRemoveRequest,
      success: ConfigRemoveResult,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.config.remove",
        summary: "Remove config values",
        description:
          "Delete one or more values from the instance configuration by path. `PATCH /config` merges and " +
          "can never remove a key; this is the deletion verb. Instance-wide, applied in one transaction, " +
          "and live without a restart. A path that names nothing is a 400 and NOTHING is removed.",
      }),
    ),
  )
  // ⚠️ Not the bare name `config`: the legacy `/config` group already answers to it, and two tag
  // entries sharing a name is an invalid `tags` array, not a merged section — a renderer draws the
  // navigation twice. This group is the deletion verb, so it says so; the plain name is what the
  // legacy surface leaves behind when ruling 11 finishes retiring it.
  .annotateMerge(
    OpenApi.annotations({
      title: "config removal",
      description:
        "Delete instance-wide configuration keys by path — the one thing a settings write cannot express, applied in a single transaction and live without a restart.",
    }),
  )
