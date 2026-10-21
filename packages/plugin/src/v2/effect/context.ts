import type { PluginOptions } from "../options.js"
import type { AgentHooks } from "./agent.js"
import type { CatalogHooks } from "./catalog.js"
import type { CommandHooks } from "./command.js"
import type { EventHooks } from "./event.js"
import type { IntegrationHooks } from "./integration.js"
import type { PluginDomain } from "./plugin.js"
import type { ReferenceHooks } from "./reference.js"
import type { ToolHooks } from "./tool.js"
import type { Reload } from "./registration.js"
import type { Declarative } from "./declaration.js"
import type { CommandV2Info } from "./command.js"
import type { AgentV2Info } from "@novaclaw/sdk/v2/types"
import type { AppHooks } from "./app.js"

export interface PluginContext {
  readonly options: PluginOptions
  readonly agent: Declarative<AgentV2Info> & Reload
  readonly app: AppHooks
  readonly catalog: Pick<CatalogHooks, "declare"> & Reload
  readonly command: Declarative<CommandV2Info> & Reload
  readonly event: EventHooks
  readonly integration: IntegrationHooks & Reload
  readonly plugin: PluginDomain
  readonly reference: Pick<ReferenceHooks, "declare"> & Reload
  readonly tool: ToolHooks
}

export interface HostPluginContext extends PluginContext {
  readonly agent: AgentHooks & Reload
  readonly catalog: CatalogHooks & Reload
  readonly command: CommandHooks & Reload
  readonly reference: ReferenceHooks & Reload
}
