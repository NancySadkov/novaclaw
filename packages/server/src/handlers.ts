import { Layer } from "effect"
import { MessageHandler } from "./handlers/message"
import { ModelHandler } from "./handlers/model"
import { ProviderHandler } from "./handlers/provider"
import { SessionHandler } from "./handlers/session"
import { FileSystemHandler } from "./handlers/fs"
import { DirectoryBrowseHandler } from "./handlers/directory-browse"
import { CommandHandler } from "./handlers/command"
import { EventHandler } from "./handlers/event"
import { AgentHandler } from "./handlers/agent"
import { HealthHandler } from "./handlers/health"
import { ClockHandler } from "./handlers/clock"
import { OperatorHandler } from "./handlers/operator"
import { TouchHandler } from "./handlers/touch"
import { TrainHandler } from "./handlers/train"
import { PtyHandler } from "./handlers/pty"
import { PtyInstanceHandler } from "./handlers/pty-instance"
import { ReferenceHandler } from "./handlers/reference"
import { LocationHandler } from "./handlers/location"
import { IntegrationHandler } from "./handlers/integration"
import { CredentialHandler } from "./handlers/credential"
import { MessengerHandler } from "./handlers/messenger"
import { ScheduleHandler } from "./handlers/schedule"
import { RecipeHandler } from "./handlers/recipe"
import { AppHandler } from "./handlers/app"
import { WorkProjectHandler } from "./handlers/work-project"
import { ConfigHandler } from "./handlers/config"
import { LogHandler } from "./handlers/log"
import { NovaGarbHandler } from "./handlers/novagarb"
import { QualityHandler } from "./handlers/quality"

type HandlerLayers =
  | typeof HealthHandler
  | typeof ClockHandler
  | typeof OperatorHandler
  | typeof TouchHandler
  | typeof TrainHandler
  | typeof LocationHandler
  | typeof AgentHandler
  | typeof SessionHandler
  | typeof MessageHandler
  | typeof ModelHandler
  | typeof ProviderHandler
  | typeof IntegrationHandler
  | typeof CredentialHandler
  | typeof MessengerHandler
  | typeof ScheduleHandler
  | typeof RecipeHandler
  | typeof AppHandler
  | typeof WorkProjectHandler
  | typeof FileSystemHandler
  | typeof DirectoryBrowseHandler
  | typeof CommandHandler
  | typeof EventHandler
  | typeof PtyHandler
  | typeof PtyInstanceHandler
  | typeof ReferenceHandler
  | typeof ConfigHandler
  | typeof LogHandler
  | typeof NovaGarbHandler
  | typeof QualityHandler

export const handlers: Layer.Layer<
  Layer.Success<HandlerLayers>,
  Layer.Error<HandlerLayers>,
  Layer.Services<HandlerLayers>
> = Layer.mergeAll(
  HealthHandler,
  ClockHandler,
  OperatorHandler,
  TouchHandler,
  TrainHandler,
  LocationHandler,
  AgentHandler,
  SessionHandler,
  MessageHandler,
  ModelHandler,
  ProviderHandler,
  IntegrationHandler,
  CredentialHandler,
  MessengerHandler,
  ScheduleHandler,
  RecipeHandler,
  AppHandler,
  WorkProjectHandler,
  FileSystemHandler,
  DirectoryBrowseHandler,
  CommandHandler,
  EventHandler,
  PtyHandler,
  PtyInstanceHandler,
  ReferenceHandler,
  ConfigHandler,
  LogHandler,
  NovaGarbHandler,
  QualityHandler,
)
