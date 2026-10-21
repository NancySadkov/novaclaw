export * as SystemContextBuiltIns from "./builtins"

import { makeLocationNode } from "../effect/app-node"
import { DateTime, Effect, Layer, Schema } from "effect"
import { Location } from "../location"
import { SystemContext } from "./index"
import { SystemContextRegistry } from "./registry"
import { FSUtil } from "../fs-util"
import { Global } from "../global"
import { SettingsConfigStore } from "../settings-config-store"
import { Shell } from "../shell"
import { McpHealthContext } from "../mcp-health-context"
import { CapabilityRegistry } from "../effect/capability-registry"

export const environmentUpdate = (previous: string, current: string): string => {
  const meaningful = (text: string) =>
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && line !== "<env>" && line !== "</env>")
  const before = meaningful(previous)
  const after = meaningful(current)
  const added = after.filter((line) => !before.includes(line))
  const subject = (line: string) => line.slice(0, line.indexOf(":") + 1 || line.length)
  const addedSubjects = new Set(added.map(subject))
  const gone = before.filter((line) => !after.includes(line) && !addedSubjects.has(subject(line)))
  if (added.length === 0 && gone.length === 0) return ["The environment you are running in is now:", current].join("\n")
  return [
    "The environment you are running in has changed:",
    ...added.map((line) => `  ${line}`),
    ...gone.map((line) => `  No longer applies: ${line}`),
  ].join("\n")
}

export interface EnvironmentObservation {
  readonly rendered: string
  readonly observedAt: number
}

export const environmentEquivalent = (previous: EnvironmentObservation, current: EnvironmentObservation): boolean =>
  previous.rendered === current.rendered

const builtIns = Layer.effectDiscard(
  Effect.gen(function* () {
    const registry = yield* SystemContextRegistry.Service
    const settingsStore = yield* SettingsConfigStore.Service
    const mcpHealth = yield* McpHealthContext.Service
    const capabilities = yield* CapabilityRegistry.Service
    const peers = (((yield* settingsStore.all()).instances ?? []) as Array<{ name: string; url: string }>).toSorted(
      (a, b) => a.name.localeCompare(b.name),
    )
    const peerLines = peers.map((peer) => {
      const key = peer.name.toUpperCase().replace(/[^A-Z0-9]+/g, "_")
      return `  Peer instance "${peer.name}": ${peer.url} — same HTTP API as this instance (sessions, registry, config). Drive it from bash, e.g. curl -u "novaclaw:$NOVACLAW_INSTANCE_${key}_TOKEN" $NOVACLAW_INSTANCE_${key}_URL/api/session (the env vars are preset).`
    })
    const environment = Effect.all([mcpHealth.lines(), capabilities.lines(), DateTime.nowAsDate]).pipe(
      Effect.map(([mcpLines, capabilityLines, observedAt]) => ({
        observedAt: observedAt.getTime(),
        rendered: [
          "<env>",
          `  Platform: ${process.platform}`,
          `  Shell: ${Shell.agentDefault()}`,
          ...(Shell.imagemagick()
            ? [
                `  Images: \`magick\` (ImageMagick 7) is on your PATH — use it to inspect, convert,`,
                `    crop, resize, annotate and DRAW. Examples: \`magick in.png out.webp\` (convert),`,
                `    \`magick identify in.png\` (dimensions/format), \`magick in.png -crop 100x80+10+10 out.png\`,`,
                `    \`magick -size 64x48 xc:navy -stroke yellow -fill none -draw "rectangle 5,5 30,30" out.png\``,
                `    (primitives: point, line, rectangle, circle, ellipse, polygon, text),`,
                `    \`magick in.png -fill red -draw "point 2,3" out.png\` (set one pixel),`,
                `    \`magick in.png -format "%[pixel:p{2,3}]" info:\` (read one pixel).`,
              ]
            : []),
          ...mcpLines.map((line) => `  ${line}`),
          ...capabilityLines.map((line) => `  ${line}`),
          ...peerLines,
          "</env>",
        ].join("\n"),
      })),
    )
    const context = SystemContext.combine([
      SystemContext.make({
        key: SystemContext.Key.make("core/environment"),
        codec: Schema.toCodecJson(
          Schema.Struct({
            rendered: Schema.String,
            observedAt: Schema.Number,
          }),
        ),
        load: environment,
        baseline: (environment) =>
          ["Here is some useful information about the environment you are running in:", environment.rendered].join(
            "\n",
          ),
        update: (previous, current) => environmentUpdate(previous.rendered, current.rendered),
        equivalent: environmentEquivalent,
      }),
    ])

    yield* registry.register({ key: SystemContext.Key.make("core/builtins"), load: Effect.succeed(context) })
  }),
)

export const layer = builtIns.pipe(Layer.provideMerge(SystemContextRegistry.layer))

export const locationLayer = layer

export const node = makeLocationNode({
  name: "system-context-builtins",
  layer,
  deps: [
    Location.node,
    SystemContextRegistry.node,
    FSUtil.node,
    Global.node,
    SettingsConfigStore.node,
    McpHealthContext.node,
    CapabilityRegistry.node,
  ],
})
