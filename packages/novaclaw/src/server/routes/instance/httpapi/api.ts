import { Schema } from "effect"
import { HttpApi, HttpApiGroup } from "effect/unstable/httpapi"
import { EventV2 } from "@novaclaw/core/event"
import { EventManifest } from "@/event-manifest"
import { Credential } from "@novaclaw/core/credential"
import { Integration } from "@novaclaw/core/integration"
import { AdhocApi } from "./groups/adhoc"
import { CapabilityApi } from "./groups/capability"
import { CommunityApi, CommunityPeerApi } from "./groups/community"
import { ClientStateApi } from "./groups/client-state"
import { DeviceLinkApi } from "./groups/device-link"
import { ConfigApi } from "./groups/config"
import { ControlApi } from "./groups/control"
import { ControlPlaneApi } from "./groups/control-plane"
import { ExperimentalApi } from "./groups/experimental"
import { FileApi } from "./groups/file"
import { InstanceApi } from "./groups/instance"
import { McpApi } from "./groups/mcp"
import { PluginApi } from "./groups/plugin"
import { PolicyApi } from "./groups/policy"
import { ProviderApi } from "./groups/provider"
import { RegistryApi } from "./groups/registry"
import { ShellApi } from "./groups/shell"
import { SyncApi } from "./groups/sync"
import { UsageApi } from "./groups/usage"
import { runtimeApi } from "@novaclaw/server/api"
import { GlobalApi } from "./groups/global"
import { Authorization } from "./middleware/authorization"
import { ExperimentalSchemaErrorMiddleware } from "./middleware/schema-error"

const EventSchema: Schema.Schema<unknown> = Schema.Union([
  ...EventManifest.Latest.values()
    .map((definition) =>
      Schema.Struct({
        id: EventV2.ID,
        type: Schema.Literal(definition.type),
        properties: definition.data,
      }).annotate({ identifier: `Event.${definition.type}` }),
    )
    .toArray(),
]).annotate({ identifier: "Event" })

export const ServerApi: HttpApi.HttpApi<"server", HttpApiGroup.Any> = runtimeApi()

export const RootHttpApi = HttpApi.make("novaclaw-root")
  .addHttpApi(ControlApi)
  .addHttpApi(ControlPlaneApi)
  .addHttpApi(GlobalApi)
  .middleware(ExperimentalSchemaErrorMiddleware)
  .middleware(Authorization)

export const InstanceHttpApi = HttpApi.make("novaclaw-instance")
  .addHttpApi(AdhocApi)
  .addHttpApi(CapabilityApi)
  .addHttpApi(PluginApi)
  .addHttpApi(UsageApi)
  .addHttpApi(CommunityApi)
  .addHttpApi(CommunityPeerApi)
  .addHttpApi(ClientStateApi)
  .addHttpApi(DeviceLinkApi)
  .addHttpApi(ConfigApi)
  .addHttpApi(ExperimentalApi)
  .addHttpApi(FileApi)
  .addHttpApi(InstanceApi)
  .addHttpApi(McpApi)
  .addHttpApi(PolicyApi)
  .addHttpApi(RegistryApi)
  .addHttpApi(ProviderApi)
  .addHttpApi(ShellApi)
  .addHttpApi(SyncApi)
  .middleware(ExperimentalSchemaErrorMiddleware)

export const NovaClawHttpApi: HttpApi.HttpApi<"novaclaw", HttpApiGroup.Any> = HttpApi.make("novaclaw")
  .addHttpApi(RootHttpApi)
  .addHttpApi(InstanceHttpApi)
  .addHttpApi(ServerApi)
  .annotate(HttpApi.AdditionalSchemas, [
    EventSchema,
    Credential.Value,
    Integration.Inputs,
    Integration.Method,
    Integration.Ref,
  ])

export type RootHttpApiType = typeof RootHttpApi
export type InstanceHttpApiType = typeof InstanceHttpApi
