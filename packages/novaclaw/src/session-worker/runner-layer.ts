export * as SessionWorkerRunnerLayer from "./runner-layer"

import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Location } from "@novaclaw/core/location"
import { PluginInternal } from "@novaclaw/core/plugin/internal"
import { SystemContextBuiltIns } from "@novaclaw/core/system-context/builtins"
import { BuiltInTools } from "@novaclaw/core/tool/builtins"
import { BashJobs } from "@novaclaw/core/tool/bash-jobs"
import { ToolPolicyBuiltin } from "@novaclaw/core/tool-policy-builtin"
import { SessionRunnerLLM } from "@novaclaw/core/session/runner/llm"
import type { SessionWorkerCapabilities } from "./capabilities"
import { SessionWorkerServices } from "./services"
import { ServerLocationServiceMap } from "../location-service-map"

export const root = LayerNode.group([
  SessionRunnerLLM.node,
  PluginInternal.node,
  SystemContextBuiltIns.node,
  BuiltInTools.node,
  BashJobs.node,
  ToolPolicyBuiltin.node,
])

export function make(capabilities: SessionWorkerCapabilities.Capabilities, location: Location.Ref) {
  return AppNodeBuilder.build(
    root,
    ServerLocationServiceMap.replacements
      .concat(SessionWorkerServices.replacements(capabilities))
      .concat([[Location.node, Location.boundNode(location)]]),
  )
}
