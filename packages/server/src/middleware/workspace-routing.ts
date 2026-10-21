import { WorkspaceV2 } from "@novaclaw/core/workspace"
import { Context } from "effect"
import { HttpApiMiddleware } from "effect/unstable/httpapi"

export class WorkspaceRouteContext extends Context.Service<
  WorkspaceRouteContext,
  {
    readonly directory: string
    readonly workspaceID?: WorkspaceV2.ID
  }
>()("@novaclaw/ExperimentalHttpApiWorkspaceRouteContext") {}

export class WorkspaceRoutingMiddleware extends HttpApiMiddleware.Service<
  WorkspaceRoutingMiddleware,
  {
    provides: WorkspaceRouteContext
  }
>()("@novaclaw/ExperimentalHttpApiWorkspaceRouting") {}
