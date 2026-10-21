import { FetchHttpClient } from "effect/unstable/http"
import { Layer } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { FSUtil } from "@novaclaw/core/fs-util"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import { Auth } from "../../src/auth"
import { Workspace } from "../../src/control-plane/workspace"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { Vcs } from "../../src/project/vcs"

export const workspaceLayerWithRuntimeFlags = (overrides: Partial<RuntimeFlags.Info>) =>
  Workspace.layer.pipe(
    Layer.provide(Auth.defaultLayer),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(EventV2Bridge.defaultLayer),
    Layer.provide(Vcs.defaultLayer),
    Layer.provide(RuntimeFlags.layer(overrides)),
    Layer.provide(FSUtil.defaultLayer),
    Layer.provide(SessionExecution.noopLayer),
    Layer.provide(SessionScheduler.layer),
    Layer.provide(Database.defaultLayer),
  )
