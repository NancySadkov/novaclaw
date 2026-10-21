export * as ServerLocationServiceMap from "./location-service-map"

import { Layer } from "effect"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { buildLocationServiceMap, LocationServiceMap } from "@novaclaw/core/location-services"
import { ExternalCommandSource } from "@novaclaw/core/command/external-command-source"
import { ExternalToolSource } from "@novaclaw/core/tool/external-tool-source"
import { AggregateExternalToolSource } from "@/tool/external-tool-source"
import { McpExternalCommandSource } from "@/mcp/external-command-source"
import { ResourcePressureContext } from "@novaclaw/core/resource-pressure-context"
import { StorageResourcePressureContext } from "@/storage/resource-pressure-context"
import { McpHealthContext } from "@novaclaw/core/mcp-health-context"
import { McpHealthReport } from "@/mcp/health-context"
import { LocalModelManager } from "@novaclaw/core/local-model-manager"
import { LocalModelRuntime } from "@/local-model/runtime"
import { CapabilityServiceWorker } from "@novaclaw/core/capability-service-worker"
import { McpCapabilityServiceWorker } from "@/mcp/capability-service-worker"

export const replacements: LayerNode.Replacements = [
  [ExternalToolSource.node, AggregateExternalToolSource.node],
  [ExternalCommandSource.node, McpExternalCommandSource.node],
  [ResourcePressureContext.node, StorageResourcePressureContext.node],
  [CapabilityServiceWorker.node, McpCapabilityServiceWorker.node],
  [McpHealthContext.node, McpHealthReport.node],
  [LocalModelManager.node, LocalModelRuntime.managerNode],
]

export const layer: Layer.Layer<LocationServiceMap.Service> = buildLocationServiceMap(replacements)

export const node = LayerNode.make({
  service: LocationServiceMap.Service,
  layer,
  deps: [],
})
