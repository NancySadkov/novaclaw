export * as ProjectsTool from "./projects"

import { Effect, Layer } from "effect"
import { ToolFailure } from "@novaclaw/llm"
import { WorkProject } from "@novaclaw/schema/work-project"
import { WorkProjects } from "../work-project/store"
import { makeLocationNode } from "../effect/app-node"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "projects"
export const metadata = {
  sideEffect: "non-idempotent",
  description:
    "Manage workgroup projects: objective, ordered phases, absolute server folder (null clears), officer assignment (null releases), phase status, pause/resume, delete. " +
    "Phase ids unique and stable. Edit, delete need current revision from list. Assignment sends objective, plan, folder to officer's chat. " +
    "Pause holds officers and workers at next safe step; resume keeps individual pauses. " +
    "Nova manages all, never assigned. Project manager: list own project, edit plan, mark phases. Others report to superior",
  input: WorkProject.Command,
  output: WorkProject.Snapshot,
} as const
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const projects = yield* WorkProjects.Service
    yield* tools
      .register({
        [name]: Tool.make({
          ...metadata,
          toModelOutput: ({ output }) => [{ type: "text", text: JSON.stringify(output) }],
          execute: (input, context) =>
            projects
              .execute(input, String(context.agent))
              .pipe(Effect.mapError((error) => new ToolFailure({ message: error.message }))),
        }),
      })
      .pipe(Effect.orDie)
  }),
)
export const node = makeLocationNode({ name: "tool/projects", layer, deps: [ToolRegistry.node, WorkProjects.node] })
