import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { InvalidRequestError } from "../errors"


export const LogLevel = Schema.Literals(["debug", "info", "warn", "error"]).annotate({
  identifier: "LogLevel",
  description: "Minimum severity — a floor, not an exact match. 'warn' returns warnings and errors.",
})

export const LogPlane = Schema.Literals(["local", "maintenance"]).annotate({
  identifier: "LogPlane",
  description:
    "'local' (default) renders every column in full — this instance's own log, for repairing it. " +
    "'maintenance' renders every column the class table does not declare content-free as " +
    "`name=<class>`, for a report you send onward. Withheld columns are NAMED, never dropped: a " +
    "silently shorter line is a lie about what the log contains.",
})

export const MAX_FILTER_CHARS = 256

export const LogReadRequest = Schema.Struct({
  level: Schema.optional(LogLevel),
  key: Schema.optional(Schema.String).annotate({
    description: "An event key or a dotted prefix of one, e.g. 'session.' or 'mcp.server.spawn.failed'.",
  }),
  subsystem: Schema.optional(Schema.String).annotate({
    description: "One subsystem name — the first segment of a key. An unknown one is a 400 naming the set.",
  }),
  correlator: Schema.optional(Schema.String).annotate({
    description: "An exact id to follow across lines: a session id, a pty id, a workspace id.",
  }),
  match: Schema.optional(Schema.String).annotate({
    description: "Case-insensitive substring anywhere on the line.",
  }),
  since: Schema.optional(Schema.String).annotate({
    description: "Only lines newer than this age: '30m', '4h', '2d'. Anything else is a 400.",
  }),
  limit: Schema.optional(Schema.Finite).annotate({
    description: "Newest matching lines to render. Clamped to the server's ceiling rather than rejected.",
  }),
  plane: Schema.optional(LogPlane),
}).annotate({ identifier: "LogReadRequest" })

export const LogReadResult = Schema.Struct({
  text: Schema.String.annotate({
    description:
      "The matching lines, oldest first, already rendered for the requested plane. Display it; do " +
      "not re-derive it — the server owns the one rendering.",
  }),
  lines: Schema.Int.annotate({ description: "How many log lines `text` contains." }),
  scanned: Schema.Int.annotate({ description: "Lines examined. 0 with no lines means an empty or absent log." }),
  truncated: Schema.Boolean.annotate({
    description: "The scan ceiling stopped the walk, so older history was not examined.",
  }),
  plane: LogPlane,
}).annotate({ identifier: "LogReadResult" })

export const LogGroup = HttpApiGroup.make("server.log")
  .add(
    HttpApiEndpoint.post("log.read", "/api/log/read", {
      payload: LogReadRequest,
      success: LogReadResult,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.log.read",
        summary: "Read this instance's own log",
        description:
          "Read `novaclaw.log` — the instance's keyed, rotated activity log — filtered and rendered " +
          "server-side. The instance's own log directory is the only source; there is no path " +
          "parameter. The response carries the rendered text and nothing structured, so there is " +
          "exactly one renderer of a log line in the product.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("log.export", "/api/log/export", {
      success: HttpApiSchema.StreamUint8Array({ contentType: "text/plain; charset=utf-8" }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.log.export",
        summary: "Stream bounded diagnostics from this instance",
        description:
          "Streams this instance's own recent activity log through the maintenance-plane projection. " +
          "The source is fixed server-side; the request accepts no filesystem path.",
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "log",
      description: "The instance's own activity log, read-only.",
    }),
  )
