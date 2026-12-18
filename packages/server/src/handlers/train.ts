import { Directory } from "@novaclaw/core/util/directory"
import { createReadStream, createWriteStream, rmSync } from "node:fs"
import path from "node:path"
import { Readable } from "node:stream"
import { Effect, Stream } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { Global } from "@novaclaw/core/global"
import { InvalidRequestError } from "@novaclaw/protocol/errors"
import { Train } from "@novaclaw/core/train"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { Database } from "@novaclaw/core/database/database"
import { SessionV2 } from "@novaclaw/core/session"
import { TrainApi, handlerLayer } from "../handler-api"

export const summaryOf = ({ log: _log, ...summary }: Train.Store.Run) => summary

const openedOf = (opened: Train.GenomeDocument) =>
  opened.ok
    ? {
        ok: true,
        document: opened.document,
        ...(opened.file === undefined ? {} : { file: opened.file }),
        ...(opened.convertedFrom === undefined ? {} : { convertedFrom: opened.convertedFrom }),
      }
    : { ok: false, error: opened.error }

const savedOf = (saved: Train.SavedGenome) =>
  saved.ok
    ? {
        ok: true,
        file: saved.file,
        ...(saved.examples === undefined ? {} : { examples: saved.examples }),
        ...(saved.problem === undefined ? {} : { problem: saved.problem }),
      }
    : { ok: false, error: saved.error }

export const pipelineView = (stored: Train.Store.Stored) => ({
  model: stored.pipeline.model,
  about: stored.pipeline.about,
  setup: stored.pipeline.setup,
  template: stored.pipeline.template,
  steps: { ...stored.pipeline.steps },
  values: { ...stored.pipeline.values },
  servedModel: stored.pipeline.servedModel,
  stepMinutes: { ...stored.pipeline.stepMinutes },
  ...(stored.health === undefined ? {} : { health: stored.health }),
})

export const statusView = (status: Train.Status, templates: readonly Train.TemplateView[]) => ({
  pipelines: status.pipelines.map(pipelineView),
  templates,
  plans: status.plans,
  ...(status.active === undefined ? {} : { active: summaryOf(status.active) }),
  queued: status.queued.map(summaryOf),
  recent: status.recent.map(summaryOf),
})

export const TrainHandler = handlerLayer(
  HttpApiBuilder.group(TrainApi, "server.train", (handlers) =>
    Effect.gen(function* () {
      const train = yield* Train.Service
      const { db } = yield* Database.Service
      const sessions = yield* SessionV2.Service
      const agents = yield* AgentConfigStore.Service
      const status = train.status().pipe(Effect.map((current) => statusView(current, train.templates())))
      const savedOrError = (parsed: Train.Parsed) => (parsed.ok ? { ok: true } : { ok: false, error: parsed.error })
      return handlers
        .handle("train.get", () => status)
        .handle("train.pipeline.save", (ctx) => train.savePipeline(ctx.payload.model, ctx.payload.definition).pipe(Effect.map(savedOrError)))
        .handle("train.pipeline.template", (ctx) => train.fromTemplate(ctx.payload).pipe(Effect.map(savedOrError)))
        .handle("train.pipeline.remove", (ctx) => train.removePipeline(ctx.payload.model))
        .handle("train.pipeline.check", (ctx) =>
          train.check(ctx.payload.model).pipe(Effect.map((health) => (health === undefined ? {} : { health }))),
        )
        .handle("train.pipeline.box", (ctx) => train.box(ctx.payload.model, ctx.payload.step))
        .handle("train.pipeline.adapters", (ctx) => train.adapters(ctx.payload.model))
        .handle("train.runsOn.get", (ctx) => train.runsOn(ctx.payload.agentID, ctx.payload.model))
        .handle("train.runsOn.set", (ctx) => train.runOn(ctx.payload.agentID, ctx.payload.model, ctx.payload.use))
        .handle("train.pipeline.forget", (ctx) => train.forget(ctx.payload.model, ctx.payload.adapter))
        .handleRaw("train.pipeline.pack", (ctx) =>
          Effect.gen(function* () {
            const packed = yield* train.pack(ctx.query.model, ctx.query.adapter)
            if (!packed.ok) return yield* new InvalidRequestError({ message: packed.error, field: "adapter" })
            const archive = packed.archive
            const body = Stream.fromReadableStream({ evaluate: () => archive.stdout, onError: (error) => error }).pipe(
              Stream.ensuring(Effect.sync(() => archive.stop())),
            )
            return HttpServerResponse.stream(body, {
              contentType: "application/x-tar",
              headers: { "content-disposition": `attachment; filename="${packed.filename}"`, "cache-control": "no-store" },
            })
          }),
        )
        .handle("train.pipeline.discover", (ctx) =>
          Effect.gen(function* () {
            if (ctx.payload.host.trim() === "") return { ok: true, hosts: [...Train.Box.sshHosts()] }
            const host = Train.Box.hostOf(ctx.payload.user, ctx.payload.host)
            if (host === undefined) return { ok: false, error: "an address is a name or IP like spark-0693.local, and a user name is letters, digits, dots, dashes or underscores" }
            const found = yield* train.discover(host)
            if (!found.ok) return { ok: false, error: found.error }
            return {
              ok: true,
              pipeline: pipelineView({ pipeline: found.pipeline }),
              ...(found.entry === undefined ? {} : { entry: found.entry }),
            }
          }),
        )
        .handle("train.pipeline.trust", (ctx) => {
          const host = Train.Box.hostOf(ctx.payload.user, ctx.payload.host)
          if (host === undefined)
            return Effect.succeed({ ok: false, lines: ["an address is a name or IP like spark-0693.local, and a user name is letters, digits, dots, dashes or underscores"] })
          return train.trust(host, ctx.payload.password)
        })
        .handle("train.pipeline.setup", (ctx) =>
          Effect.gen(function* () {
            const current = yield* train.status()
            const model = ctx.payload.model ?? current.plans.find((plan) => plan.agent === ctx.payload.agent)?.model
            const stored = model === undefined ? undefined : current.pipelines.find((item) => item.pipeline.model === model)
            const agentName =
              ctx.payload.agent === undefined
                ? undefined
                : AgentConfigStore.fold((yield* agents.agents())[ctx.payload.agent] ?? [])?.name?.trim() || ctx.payload.agent
            const outcome = yield* Train.SetupRequest.send(
              { db, sessions },
              {
                templates: train.templates(),
                ...(model === undefined ? {} : { model }),
                ...(agentName === undefined ? {} : { agentName }),
                ...(stored === undefined ? {} : { stored }),
              },
            )
            return outcome === "sent" ? { ok: true } : { ok: false, error: "Nova has no chat on this instance yet" }
          }),
        )
        .handle("train.runs.get", (ctx) => train.agentRuns(ctx.params.agentID).pipe(Effect.map((runs) => ({ runs: runs.map(summaryOf) }))))
        .handle("train.plan.set", (ctx) =>
          train.setPlan(ctx.params.agentID, ctx.payload).pipe(
            Effect.map((planned) => (planned.ok ? { ok: true, plan: planned.plan } : { ok: false, error: planned.error })),
          ),
        )
        .handle("train.plan.remove", (ctx) =>
          Effect.gen(function* () {
            const existed = (yield* train.status()).plans.some((plan) => plan.agent === ctx.params.agentID)
            yield* train.removePlan(ctx.params.agentID)
            return { removed: existed }
          }),
        )
        .handle("train.run.start", (ctx) =>
          train
            .start(ctx.payload)
            .pipe(Effect.map((begun) => ("run" in begun ? { run: summaryOf(begun.run) } : { refused: begun.refused }))),
        )
        .handle("train.run.cancel", (ctx) =>
          train.cancel(ctx.params.runID).pipe(Effect.map((cancelled) => ({ cancelled }))),
        )
        .handle("train.lora.get", (ctx) =>
          train.lora(ctx.params.agentID).pipe(Effect.map((lora) => (lora === undefined ? {} : { lora }))),
        )
        .handle("train.lora.lever", (ctx) =>
          train
            .lever(ctx.params.agentID, ctx.payload.lever)
            .pipe(
              Effect.map((pulled) =>
                pulled.ok
                  ? { ok: true, message: pulled.message, ...(pulled.run === undefined ? {} : { run: summaryOf(pulled.run) }) }
                  : { ok: false, error: pulled.error },
              ),
            ),
        )
        .handleRaw("train.lora.export", (ctx) =>
          Effect.gen(function* () {
            const exported = yield* train.exportLora(ctx.params.agentID, ctx.query.adapter)
            if (!exported.ok) return yield* new InvalidRequestError({ message: exported.error, field: "adapter" })
            const file = exported.file
            const body = Stream.fromReadableStream({
              evaluate: () => Readable.toWeb(createReadStream(file)) as unknown as ReadableStream<Uint8Array>,
              onError: (error) => error,
            }).pipe(Stream.ensuring(Effect.sync(() => rmSync(file, { force: true }))))
            return HttpServerResponse.stream(body, {
              contentType: "application/zip",
              headers: { "content-disposition": `attachment; filename="${exported.filename}"`, "cache-control": "no-store" },
            })
          }),
        )
        .handleRaw("train.lora.import", (ctx) =>
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest
            const file = path.join(Global.Path.data, "train", "imports", `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.zip`)
            yield* Effect.promise(() => Directory.ensure(path.dirname(file)))
            const sink = createWriteStream(file)
            const received = yield* request.stream.pipe(
              Stream.runForEach((chunk) =>
                Effect.promise(
                  () =>
                    new Promise<void>((resolve, reject) => {
                      sink.write(chunk, (error) => (error ? reject(error) : resolve()))
                    }),
                ),
              ),
              Effect.flatMap(() => Effect.promise(() => new Promise<number>((resolve) => sink.end(() => resolve(sink.bytesWritten))))),
              Effect.catch((error) =>
                Effect.sync(() => {
                  sink.destroy()
                  return error instanceof Error ? error.message : String(error)
                }),
              ),
            )
            if (typeof received === "string" || received === 0) {
              rmSync(file, { force: true })
              return yield* new InvalidRequestError({ message: typeof received === "string" ? `the file did not arrive: ${received}` : "the file is empty", field: "body" })
            }
            const pulled = yield* train.loadLora(ctx.params.agentID, { kind: "file", file }).pipe(Effect.ensuring(Effect.sync(() => rmSync(file, { force: true }))))
            return yield* HttpServerResponse.json(
              pulled.ok
                ? { ok: true, message: pulled.message, ...(pulled.run === undefined ? {} : { run: summaryOf(pulled.run) }) }
                : { ok: false, error: pulled.error },
            ).pipe(Effect.orDie)
          }),
        )
        .handle("train.genome.choose", (ctx) =>
          train
            .chooseGenome(ctx.params.agentID, ctx.payload.file)
            .pipe(Effect.map((chosen) => (chosen.ok ? { ok: true, file: chosen.file, examples: chosen.examples, name: chosen.name } : { ok: false, error: chosen.error }))),
        )
        .handle("train.genome.document", (ctx) => train.genomeDocument(ctx.params.agentID).pipe(Effect.map(openedOf)))
        .handle("train.genome.open", (ctx) => train.openGenome(ctx.params.agentID, ctx.payload.file).pipe(Effect.map(openedOf)))
        .handle("train.genome.description", (ctx) =>
          train
            .genomeDescription(ctx.params.agentID)
            .pipe(
              Effect.map((read) =>
                read.ok
                  ? { ok: true, file: read.file, ...(read.description === undefined ? {} : { description: read.description }) }
                  : { ok: false, error: read.error },
              ),
            ),
        )
        .handle("train.genome.save", (ctx) => train.saveGenomeDocument(ctx.params.agentID, ctx.payload.document).pipe(Effect.map(savedOf)))
        .handle("train.genome.example", (ctx) =>
          train
            .exampleGenome(ctx.params.agentID)
            .pipe(Effect.map((written) => (written.ok ? { ok: true, file: written.file } : { ok: false, error: written.error }))),
        )
        .handle("train.genome.parts", (ctx) => train.saveGenomeParts(ctx.params.agentID, ctx.payload).pipe(Effect.map(savedOf)))
        .handleRaw("train.genome.zip", (ctx) =>
          Effect.gen(function* () {
            const exported = yield* train.exportGenome(ctx.params.agentID)
            if (!exported.ok) return yield* new InvalidRequestError({ message: exported.error, field: "agentID" })
            return HttpServerResponse.uint8Array(exported.zip, {
              contentType: "application/zip",
              headers: { "content-disposition": `attachment; filename="${exported.filename}"`, "cache-control": "no-store" },
            })
          }),
        )
        .handle("train.genome.import", (ctx) => {
          const { source, zip, file } = ctx.payload
          if ((source === undefined) === (zip === undefined))
            return Effect.succeed({ ok: false, error: "send the genome as source text or as a base64 zip, one of them" })
          return train
            .importGenome(ctx.params.agentID, zip === undefined ? { text: source! } : { zip: Uint8Array.from(Buffer.from(zip, "base64")) }, file)
            .pipe(Effect.map(savedOf))
        })
        .handle("train.genome.epoch", (ctx) =>
          train.genomeEpoch(ctx.params.agentID, ctx.payload).pipe(
            Effect.map((linked) =>
              linked.ok
                ? {
                    ok: true,
                    examples: linked.examples,
                    spliced: linked.spliced,
                    duplicates: linked.duplicates,
                    withoutThinking: linked.withoutThinking,
                    byModel: linked.byModel,
                    germline: linked.germline,
                    sections: linked.sections,
                    warnings: linked.warnings,
                    jsonl: linked.jsonl,
                  }
                : { ok: false, error: linked.error },
            ),
          ),
        )
        .handle("train.genome.recombine", (ctx) =>
          train.recombineGenome(ctx.params.agentID, ctx.payload).pipe(
            Effect.map((child) =>
              child.ok
                ? { ok: true, file: child.file, name: child.name, generation: child.generation, conversations: child.conversations }
                : { ok: false, error: child.error },
            ),
          ),
        )
        .handle("train.run.get", (ctx) =>
          train.run(ctx.params.runID).pipe(Effect.map((run) => (run === undefined ? {} : { run }))),
        )
    }),
  ),
)
