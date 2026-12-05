export * as BuiltInTools from "./builtins"

import { makeLocationNode } from "../effect/app-node"
import { Layer } from "effect"
import { BashTool } from "./bash"
import { ApplyPatchTool } from "./apply-patch"
import * as ConfigureTool from "./deferred/configure.gen"
import { DefineToolTool } from "./define-tool"
import { DocsTool } from "./docs"
import { EditTool } from "./edit"
import { GlobTool } from "./glob"
import { GrepTool } from "./grep"
import { JsTool } from "./js"
import * as DbRegistryTool from "./deferred/db-registry.gen"
import * as DeviceTool from "./deferred/device.gen"
import * as LogTool from "./deferred/log.gen"
import * as MediaCreateTool from "./deferred/media-create.gen"
import * as MediaListenTool from "./deferred/media-listen.gen"
import * as TextClassifyTool from "./deferred/text-classify.gen"
import * as MediaTrainTool from "./deferred/media-train.gen"
import * as MessengerTool from "./deferred/messenger.gen"
import * as NudgeTool from "./deferred/nudge.gen"
import * as TrainTool from "./deferred/train.gen"
import * as ScheduleTool from "./deferred/schedule.gen"
import * as ProfileTool from "./deferred/profile.gen"
import { SelfTool } from "./self"
import * as QualityProvisionTool from "./deferred/quality-provision.gen"
import { ReadTool } from "./read"
import * as SessionTool from "./deferred/session.gen"
import * as ResourceStatusTool from "./deferred/resource-status.gen"
import * as ReadHexTool from "./deferred/read-hex.gen"
import * as RecipeTool from "./deferred/recipe.gen"
import * as RegisterAppTool from "./deferred/register-app.gen"
import * as RevertTool from "./deferred/revert.gen"
import { TodoWriteTool } from "./todowrite"
import { ToolManualTool } from "./tool-manual"
import { ToolCallTool } from "./tool-call"
import { ToolSearchTool } from "./tool-search"
import * as TrashTool from "./deferred/trash.gen"
import * as ComputerTool from "./deferred/computer.gen"
import * as BrowserTool from "./deferred/browser.gen"
import { WebFetchTool } from "./webfetch"
import { WebSearchTool } from "./websearch"
import { ColleagueTool } from "./colleague"
import { CoordinationTool } from "./coordination"
import { ProjectsTool } from "./projects"
import * as CommunityTool from "./deferred/community.gen"
import { ExitTool } from "./exit"
import { MemoClearTool } from "./memo-clear"
import { MemoSetTool } from "./memo-set"
import { WriteTool } from "./write"
import * as WriteHexTool from "./deferred/write-hex.gen"

export const node = makeLocationNode({
  name: "built-in-tools",
  layer: Layer.empty,
  deps: [
    ApplyPatchTool.node,
    BashTool.node,
    ConfigureTool.node,
    DefineToolTool.node,
    DocsTool.node,
    EditTool.node,
    GlobTool.node,
    GrepTool.node,
    JsTool.node,
    LogTool.node,
    DbRegistryTool.node,
    MemoClearTool.node,
    MemoSetTool.node,
    MediaCreateTool.node,
    MediaListenTool.node,
    TextClassifyTool.node,
    DeviceTool.node,
    MediaTrainTool.node,
    MessengerTool.node,
    NudgeTool.node,
    TrainTool.node,
    ScheduleTool.node,
    ProfileTool.node,
    QualityProvisionTool.node,
    ReadTool.node,
    ReadHexTool.node,
    RecipeTool.node,
    SelfTool.node,
    SessionTool.node,
    ResourceStatusTool.node,
    RegisterAppTool.node,
    RevertTool.node,
    TodoWriteTool.node,
    ToolManualTool.node,
    ToolCallTool.node,
    ToolSearchTool.node,
    TrashTool.node,
    ComputerTool.node,
    BrowserTool.node,
    WebFetchTool.node,
    WebSearchTool.node,
    WriteTool.node,
    WriteHexTool.node,
    ColleagueTool.node,
    CoordinationTool.node,
    ProjectsTool.node,
    CommunityTool.node,
    ExitTool.node,
  ],
})
