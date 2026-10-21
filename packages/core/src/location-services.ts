import { Effect, Layer, LayerMap } from "effect"
import { AdhocGuidance } from "./adhoc-tools/guidance"
import { AgentV2 } from "./agent"
import { Catalog } from "./catalog"
import { CapabilityServiceRegistry } from "./capability-service-registry"
import { CapabilityServiceRuntime } from "./capability-service-runtime"
import { CapabilityServiceWorker } from "./capability-service-worker"
import { CommandV2 } from "./command"
import { ExternalCommandSource } from "./command/external-command-source"
import { Config } from "./config"
import { LayerNode } from "./effect/layer-node"
import { CapabilityRegistry } from "./effect/capability-registry"
import { Node } from "./effect/app-node"
import { FileMutation } from "./file-mutation"
import { FileObservation } from "./file-observation"
import { FileSystem } from "./filesystem"
import { FSUtil } from "./fs-util"
import { FileSystemSearch } from "./filesystem/search"
import { Watcher } from "./filesystem/watcher"
import { Image } from "./image"
import { Integration } from "./integration"
import { Location } from "./location"
import { LocationMutation } from "./location-mutation"
import { LocationServiceMap } from "./location-service-map"
import { BootProfile } from "./observability/boot-profile"
import { displayPath } from "./util/path"
import { PermissionV2 } from "./permission"
import { PluginV2 } from "./plugin"
import { PluginInternal } from "./plugin/internal"
import { Policy } from "./policy"
import { Pty } from "./pty"
import { Reference } from "./reference"
import { ReferenceGuidance } from "./reference/guidance"
import * as SessionRunnerLLM from "./session/runner/llm"
import { SessionRunnerModel } from "./session/runner/model"
import { SessionTodo } from "./session/todo"
import { SessionSpawner } from "./session/spawner"
import { Snapshot } from "./snapshot"
import { SystemContextBuiltIns } from "./system-context/builtins"
import { SystemContextRegistry } from "./system-context/registry"
import { BuiltInTools } from "./tool/builtins"
import { ExternalToolSource } from "./tool/external-tool-source"
import { ReadToolFileSystem } from "./tool/read-filesystem"
import { ToolRegistry } from "./tool/registry"
import { ToolPolicyGate } from "./tool-policy-gate"
import { ToolPolicyBuiltin } from "./tool-policy-builtin"
import { ToolOutputStore } from "./tool-output-store"
import { ToolCatalogueGuidance } from "./tool-catalogue-guidance"
import { Log } from "@novaclaw/schema/log"

export { LocationServiceMap } from "./location-service-map"

export const locationServices = LayerNode.group([
  Location.node,
  Policy.node,
  Config.node,
  CapabilityServiceRegistry.node,
  CapabilityServiceWorker.node,
  CapabilityServiceRuntime.node,
  AgentV2.node,
  CommandV2.node,
  ExternalCommandSource.node,
  Reference.node,
  Integration.node,
  Catalog.node,
  PluginV2.node,
  PluginInternal.node,
  FileSystemSearch.node,
  FileSystem.node,
  Watcher.node,
  Pty.node,
  AdhocGuidance.node,
  SystemContextRegistry.node,
  SystemContextBuiltIns.node,
  LocationMutation.node,
  FileMutation.node,
  FileObservation.node,
  PermissionV2.node,
  ToolOutputStore.node,
  ExternalToolSource.node,
  ToolPolicyGate.node,
  ToolPolicyBuiltin.node,
  ToolRegistry.node,
  ToolRegistry.toolsNode,
  ToolCatalogueGuidance.node,
  Image.node,
  ReferenceGuidance.node,
  SessionTodo.node,
  SessionSpawner.node,
  ReadToolFileSystem.node,
  BuiltInTools.node,
  SessionRunnerModel.node,
  Snapshot.node,
  SessionRunnerLLM.node,
])

export type LocationServices = LayerNode.Output<typeof locationServices>
export type LocationError = LayerNode.Error<typeof locationServices>

const canonicalRef = (ref: Location.Ref): Location.Ref => {
  const directory = FSUtil.resolve(ref.directory)
  return ref.workspaceID === undefined
    ? ({ directory } as Location.Ref)
    : ({ directory, workspaceID: ref.workspaceID } as Location.Ref)
}

let profiledServices: typeof locationServices | undefined
function servicesForBoot(): typeof locationServices {
  if (!BootProfile.enabled()) return locationServices
  profiledServices ??= BootProfile.instrumentNodeTree(locationServices)
  return profiledServices
}

let locationBoots = 0

export function buildLocationServiceMap(
  replacements: LayerNode.Replacements = [],
): Layer.Layer<LocationServiceMap.Service> {
  const boundReplacements = CapabilityRegistry.bind(locationServices, replacements)
  return Layer.effect(
    LocationServiceMap.Service,
    Effect.map(
      LayerMap.make(
        (ref: Location.Ref) => {
          BootProfile.mark("location:boot-start")
          let allReplacements: LayerNode.Replacement[] = boundReplacements.concat([
            [Location.node, Location.boundNode(ref)],
          ])
          if (BootProfile.enabled())
            allReplacements = allReplacements.map(
              ([source, replacement]): LayerNode.Replacement => [
                source,
                BootProfile.instrumentReplacement(replacement),
              ],
            )
          const location = LayerNode.hoist(servicesForBoot(), Node.tags.values.global, allReplacements)

          return LayerNode.compile(location.node).pipe(
            Layer.fresh,
            Layer.tap(() =>
              Log.event("location.services.boot", {
                directory: ref.directory,
                workspaceID: ref.workspaceID ?? "(none)",
              }),
            ),
            Layer.tap(() =>
              Effect.sync(() => {
                BootProfile.mark("location:booted")
                const warm = locationBoots++ > 0
                BootProfile.report(
                  `location ${warm ? "warm" : "cold"} · ${displayPath(ref.directory)}`,
                  BootProfile.PHASES.location,
                  { origin: "segment" },
                )
              }),
            ),
            Layer.provide(
              Layer.tap(LayerNode.compile(location.hoisted), () =>
                Effect.sync(() => BootProfile.mark("location:globals-built")),
              ),
            ),
          )
        },
        { idleTimeToLive: "60 minutes" },
      ),
      (map) => ({
        ...map,
        get: (ref) => map.get(canonicalRef(ref)),
        contextEffect: (ref) => map.contextEffect(canonicalRef(ref)),
        invalidate: (ref) => map.invalidate(canonicalRef(ref)),
      }),
    ),
  )
}

export const locationServiceMapLayer = buildLocationServiceMap()
