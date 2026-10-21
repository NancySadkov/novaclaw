import { Schema } from "effect"
import { HttpApiEndpoint, OpenApi } from "effect/unstable/httpapi"

export const MemoryReading = Schema.Union([
  Schema.Struct({
    known: Schema.Literal(true),
    source: Schema.String,
    crosscheck: Schema.String,
    usedBytes: Schema.Finite,
    limitBytes: Schema.Finite,
  }),
  Schema.Struct({ known: Schema.Literal(false), reason: Schema.String }),
])

export const InstancePressureEndpoint = HttpApiEndpoint.get("instance.pressure.get", "/api/instance/pressure", {
  success: Schema.Struct({
    measuredAt: Schema.Finite,
    memory: MemoryReading,
    level: Schema.String,
    memoryLevel: Schema.String,
  }),
}).annotateMerge(
  OpenApi.annotations({
    identifier: "v2.instance.pressure.get",
    summary: "Get instance pressure",
    description: "Report cheap host memory pressure without recursive storage accounting.",
  }),
)

export const ProcessMemoryEndpoint = HttpApiEndpoint.get("process.memory.get", "/api/memory-layout", {
  success: Schema.Struct({
    measuredAt: Schema.Finite,
    metric: Schema.String,
    host: MemoryReading,
    server: Schema.Struct({
      pid: Schema.Finite,
      rssBytes: Schema.Finite,
      heapTotalBytes: Schema.Finite,
      heapUsedBytes: Schema.Finite,
      externalBytes: Schema.Finite,
      arrayBuffersBytes: Schema.Finite,
      bytes: Schema.NullOr(Schema.Finite),
    }),
    processes: Schema.Array(
      Schema.Struct({
        pid: Schema.Finite,
        role: Schema.String,
        label: Schema.String,
        startedAt: Schema.NullOr(Schema.Finite),
        bytes: Schema.NullOr(Schema.Finite),
      }),
    ),
    note: Schema.String,
  }),
}).annotateMerge(
  OpenApi.annotations({
    identifier: "v2.process.memory.get",
    summary: "Get the process memory layout",
    description:
      "Per-process memory for the instance server and its live session workers, plus the server runtime's heap breakdown. Read from outside each process; commit on Windows, RSS on Linux.",
  }),
)
