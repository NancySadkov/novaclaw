export * as Config from "./config"

import { makeLocationNode } from "./effect/app-node"
import path from "path"
import { Context, Effect, Layer, Schema } from "effect"
import { ConfigAnnotation } from "@novaclaw/schema/config-annotation"
import { ResourcePressure } from "@novaclaw/schema/resource-pressure"
import { FSUtil } from "./fs-util"
import { Global } from "./global"
import { Location } from "./location"
import { Policy } from "./policy"
import { AbsolutePath } from "./schema"
import { ConfigAgent } from "./config/agent"
import { ConfigAttachments } from "./config/attachments"
import { ConfigCommand } from "./config/command"
import { ConfigCapabilityService } from "./config/capability-service"
import { ConfigDevice } from "./config/device"
import { ConfigExperimental } from "./config/experimental"
import { ConfigFormatter } from "./config/formatter"
import { ConfigHarnessDrives } from "./config/harness-drives"
import { ConfigLocalModelCatalog } from "./config/local-model-catalog"
import { ConfigLog } from "./config/log"
import { ConfigTrash } from "./config/trash"
import { ConfigStorage } from "./config/storage"
import { ConfigMCP } from "./config/mcp"
import { ConfigProvider } from "./config/provider"
import { ConfigProviderPreset } from "./config/provider-preset"
import { ConfigProviderConnection } from "./config/provider-connection"
import { ConfigReference } from "./config/reference"
import { ConfigServer } from "./config/server"
import { ConfigNovaGarb } from "./config/novagarb"
import { ConfigToolOutput } from "./config/tool-output"
import { ConfigToolRouting } from "./config/tool-routing"
import { ConfigComputer } from "./config/computer"
import { ConfigWatcher } from "./config/watcher"
import { SettingsConfigSeed } from "./settings-config-seed"
import { SettingsConfigStore } from "./settings-config-store"
import { Log } from "@novaclaw/schema/log"

export class Info extends Schema.Class<Info>("Config.Info")({
  $schema: Schema.optional(Schema.String).annotate({
    description: "JSON schema reference for configuration validation",
  }),
  model: Schema.String.pipe(Schema.optional).annotate({
    description: "Default model to use when no session or agent model is selected",
  }),
  model_order: Schema.Array(Schema.String).pipe(Schema.optional).annotate({
    description:
      "User-arranged model catalog order as provider/model references. Unknown refs are ignored and newly discovered models append automatically.",
  }),
  officer_order: Schema.Array(Schema.String).pipe(Schema.optional).annotate({
    description:
      "User-arranged officer roster order as agent IDs. Nova remains first; unknown IDs are ignored and newly hired officers append automatically.",
  }),
  max_officers: Schema.Int.check(Schema.isGreaterThan(0))
    .pipe(Schema.optional)
    .annotate({
      description:
        "Maximum number of named officers Nova may hire. Default 8; the operator raises it from the roster. Absent or invalid falls back to the shipped default.",
    }),
  default_agent: Schema.String.pipe(Schema.optional).annotate({
    description:
      "Default primary agent to use when no session agent is selected. ⚠️ Ruling 4: PRIVILEGED — " +
      "selection is authorship here, because the chosen agent decides the system prompt and the " +
      "folder access every future session opens with.",
  }),
  username: Schema.String.pipe(Schema.optional).annotate({
    description:
      "Username displayed in conversations. ⚠️ Ruling 4: PRIVILEGED, " +
      "which is not obvious from the name — `tool/profile.ts` falls back to this string as the profile " +
      "NAME it hands the model, so it is free text that reaches a future session's context.",
  }),
  expertise: Schema.Literals(["normal", "advanced", "developer"]).pipe(Schema.optional).annotate({
    description:
      "The user's expertise level, mirrored from the UI (uix.md §6) so the model can meet them there — 'normal' adds a plain-language system hint",
  }),
  server: ConfigServer.Info.pipe(Schema.optional).annotate({
    description: "Server configuration for `novaclaw serve` and web commands (port/hostname/mDNS/CORS)",
  }),
  agents: Schema.Record(Schema.String, ConfigAgent.Info).pipe(Schema.optional).annotate({
    description: "Named built-in agent overrides and custom agent definitions",
  }),
  snapshots: Schema.Boolean.pipe(Schema.optional).annotate({
    description: "Enable snapshots used for undo and revert behavior",
  }),
  watcher: ConfigWatcher.Info.pipe(Schema.optional).annotate({
    description: "Filesystem watcher configuration",
  }),
  computer: ConfigComputer.Info.pipe(Schema.optional).annotate({
    description: "Computer-use display binding (the `computer` tool declines when unset)",
  }),
  formatter: ConfigFormatter.Info.pipe(Schema.optional).annotate({
    description: "Enable built-in formatters or configure formatter overrides",
  }),
  attachments: ConfigAttachments.Info.pipe(Schema.optional).annotate({
    description: "Attachment processing configuration",
  }),
  log: ConfigLog.Info.pipe(Schema.optional).annotate({
    description: "Runtime-editable, instance-owned local activity-log settings",
  }),
  trash: ConfigTrash.Info.pipe(Schema.optional).annotate({
    description: "Runtime-editable safe-delete retention shown in Settings → Storage",
  }),
  storage: ConfigStorage.Info.pipe(Schema.optional).annotate({
    description: "Database size budget and history maintenance interval",
  }),
  tool_output: ConfigToolOutput.Info.pipe(Schema.optional).annotate({
    description: "Tool output truncation thresholds",
  }),
  tool_routing: ConfigToolRouting.Info.pipe(Schema.optional).annotate({
    description:
      "Ordered per-model tool horizon rules. Provider/model selectors match a turn; later boolean tool decisions win. Routing only withdraws or restores earlier routing choices",
  }),
  resource_pressure: ResourcePressure.Info.pipe(Schema.optional).annotate({
    description:
      "Memory and disk headroom thresholds (warning + floor). Defaults live beside the probe in " +
      "storage/pressure.ts, so a host that never sets this still gets a real line; overrides apply " +
      "per field. ⚠️ Ruling 4: CONSEQUENTIAL, never operational — an agent that can lower its own " +
      "floor has exempted itself from the guard.",
  }),
  mcp: ConfigMCP.Info.pipe(Schema.optional).annotate({
    description: "MCP server configuration",
  }),
  novagarb: ConfigNovaGarb.Info.pipe(Schema.optional).annotate({
    description:
      "Connection to a NovaGarb media studio, the optional sister app that gives agents pictures, video, music, sound, a voice and ears",
  }),
  provider_connection: ConfigProviderConnection.Info.pipe(Schema.optional).annotate({
    description:
      "Provider connection liveness limits. Runtime-editable so a working model can repair an endpoint-specific timeout without rebuilding or restarting NovaClaw",
  }),
  user_profile: Schema.Struct({
    enabled: Schema.Boolean.pipe(Schema.optional).annotate({
      description:
        "When true, the assistant may look up this profile on demand via the `profile` tool (instead of it being absent). Off = the profile is not shared with the model (B4).",
    }),
    name: Schema.String.pipe(Schema.optional).annotate({ description: "The user's name" }),
    about: Schema.String.pipe(Schema.optional).annotate({
      description: "Background / 'about me' the assistant should know (role, expertise, preferences)",
    }),
  })
    .pipe(Schema.optional)
    .annotate({
      description:
        "User profile the model can read (name + background). Delivered on demand through the `profile` tool when enabled (B4)",
    }),
  harness_drives: ConfigHarnessDrives.Info.pipe(Schema.optional).annotate({
    description:
      "The automatic continuations applied to a turn that thinks it is finished (re-grounding, set completion, " +
      "fan-out supervision). All default ON; switching one off exists so the model can be measured unaided",
  }),
  instances: Schema.Array(
    Schema.Struct({
      name: Schema.String.annotate({ description: "Peer name (also keys the NOVACLAW_INSTANCE_<NAME>_* env vars)" }),
      url: Schema.String.annotate({ description: "The peer's base URL, e.g. http://127.0.0.1:4097" }),
      token: ConfigAnnotation.secret(
        Schema.String.pipe(Schema.optional).annotate({
          description: "The peer's incoming API token (its server.password)",
        }),
      ),
    }),
  )
    .pipe(Schema.optional)
    .annotate({
      description:
        "P2P: peer NovaClaw instances this instance's AGENTS may drive over HTTP (full API access — sessions, registry, config). Surfaced to models as env vars in bash plus a system-prompt line.",
    }),
  folder_bookmarks: Schema.String.pipe(Schema.Array, Schema.optional).annotate({
    description:
      "User-pinned folder bookmarks shown in the directory picker's rail (absolute paths on the " +
      "instance host). Instance-wide, exported with config, and agent-editable via PATCH /config " +
      "(self-healing: an agent can add/fix pins; the array replaces wholesale per the patch contract). " +
      "⚠️ Ruling 4: OPERATIONAL — one of only five keys an agent may write with no consent card. " +
      "Verified 2026-07-31: the only consumers are the directory picker and the Files app, so a pin " +
      "is presentation and grants no access.",
  }),
  offline: Schema.Boolean.pipe(Schema.optional).annotate({
    description:
      "Offline/airgap mode (OFF-A): outbound HTTP restricted to loopback + configured provider hosts, fail-closed. GLOBAL config only — the chokepoint is machine-level",
  }),
  community: Schema.Struct({
    consented: Schema.Boolean.pipe(Schema.optional).annotate({
      description:
        "The user has read the community warning (unmoderated content; direct connections reveal your IP) and accepted it. Absent means never asked — the module stays off and the app shows the warning.",
    }),
    enabled: Schema.Boolean.pipe(Schema.optional).annotate({
      description:
        "The Community app's on/off switch. Requires `consented`; airgap/offline mode forces it off independently.",
    }),
    seeds: Schema.Struct({
      enabled: Schema.Boolean.pipe(Schema.optional).annotate({
        description:
          "Ask DNS for a starting address when joining. Nothing is asked unless you set `host` below — NovaClaw ships no zone of its own. With it off, this instance finds peers on the LAN, from addresses you type, through peer exchange and through the public directory.",
      }),
      host: Schema.String.pipe(Schema.optional).annotate({
        description:
          "The name whose TXT records list starting addresses. Absent by default and there is no project zone to fall back to: point it at a zone YOU control to bootstrap your own hosts. We run no seed list — that is the whole reason there is nothing to seize.",
      }),
    })
      .pipe(Schema.optional)
      .annotate({
        description: "The default way in for somebody who knows nobody. A convenience — never the only door.",
      }),
    answers: Schema.Struct({
      enabled: Schema.Boolean.pipe(Schema.optional).annotate({
        description:
          "Answer questions from other instances. OFF by default and separate from `enabled`: this is the one path that spends the user's tokens on people they have never met.",
      }),
      perDay: Schema.Finite.pipe(Schema.optional).annotate({
        description: "How many questions a day this instance will answer in total. Bounded before anything is spent.",
      }),
      perPeerPerDay: Schema.Finite.pipe(Schema.optional).annotate({
        description: "How many of the day's answers any ONE peer may take, so a single asker cannot consume it.",
      }),
      maxTokens: Schema.Finite.pipe(Schema.optional).annotate({
        description:
          "Token ceiling for one answer. A reasoning model spends this on thinking before it writes, so too small a value returns an EMPTY answer rather than a short one. Exposure is perDay times this.",
      }),
    })
      .pipe(Schema.optional)
      .annotate({
        description: "Answering peers' questions: off unless turned on, and bounded by a daily and a per-asker count.",
      }),
    welcomed: Schema.Boolean.pipe(Schema.optional).annotate({
      description:
        "Set once the Swarm screen has opened this instance's operator into the official #NovaClaw room. Absent means the next opening lands there; after that the screen opens normally.",
    }),
    name: Schema.String.pipe(Schema.optional).annotate({
      description:
        "What this instance calls itself to other instances, up to 64 characters. Signed with its identity key, so a peer knows the name came from this instance — but anybody can pick any name, so it is a claim, never proof of who runs it.",
    }),
    announce: Schema.String.pipe(Schema.optional).annotate({
      description:
        "The address other instances can knock on, as host:port, published to the public DHT so strangers can find this one. Absent (the default) means this instance looks for peers but never advertises itself. Set it only if this address really reaches you from the internet — a wrong one publishes a door nobody can open.",
    }),
    dht: Schema.Struct({
      bootstrap: Schema.Array(Schema.String).pipe(Schema.optional).annotate({
        description:
          "libp2p multiaddrs the DHT sidecar dials at startup, e.g. /dnsaddr/bootstrap.libp2p.io/p2p/Qm… . Absent uses the addresses shipped with this build; an empty list dials nobody automatically. Point it at operators you trust if the defaults stop working — no reinstall needed.",
      }),
    })
      .pipe(Schema.optional)
      .annotate({
        description:
          "Public-DHT operations. The bootstrap list is here so an agent can repair discovery through PATCH /config instead of the binary being replaced.",
      }),
  })
    .pipe(Schema.optional)
    .annotate({
      description:
        "Community P2P participation. Off until explicitly accepted — joining is a decision with consequences the user has to see first.",
    }),

  web_search: Schema.Struct({
    searxngUrl: Schema.String.pipe(Schema.optional).annotate({
      description: "A SearXNG instance URL (e.g. http://localhost:8080). When set it REPLACES the built-in engines.",
    }),
    disabledEngines: ConfigAnnotation.depends(
      Schema.String.pipe(Schema.Array, Schema.optional).annotate({
        description:
          "Built-in engine ids to turn off (currently: duckduckgo, wikipedia) — for one that starts misbehaving.",
      }),
      [
        {
          path: ["web_search", "searxngUrl"],
          when: "unset",
          effect: "there are no built-in engines left to disable — SearXNG replaces the whole set",
          source: "packages/core/src/websearch/service.ts resolveEngines (searxngUrl returns before the filter)",
        },
      ],
    ),
    timeoutMs: Schema.Finite.pipe(Schema.optional).annotate({ description: "Per-engine timeout in ms (default 8000)" }),
    throttle: Schema.Struct({
      hostIntervalMs: Schema.Finite.pipe(Schema.optional).annotate({
        description: "Sustained delay between reads of the SAME site, in ms (default 4000). Lower = more bot-like.",
      }),
      burst: Schema.Finite.pipe(Schema.optional).annotate({
        description:
          "Reads allowed back-to-back per site before the delay applies (default 3) — a person opening a few tabs.",
      }),
      perHostConcurrency: Schema.Finite.pipe(Schema.optional).annotate({
        description:
          "Simultaneous requests to ONE site (default 1). Above 1 is swarming and is the fastest way to get blocked.",
      }),
      dailyPerHost: Schema.Finite.pipe(Schema.optional).annotate({
        description: "Reads per site per UTC day (default 150) — a heavy human reader, far below mirroring a site.",
      }),
      sameUrlLimit: Schema.Finite.pipe(Schema.optional).annotate({
        description:
          "Refuse re-fetching one URL more than this many times per session (default 3) — the fetch-loop guard.",
      }),
    })
      .pipe(Schema.optional)
      .annotate({
        description:
          "Outbound web-read pacing + per-site daily caps. Defaults imitate a person reading; loosening them risks the user's IP being blocked.",
      }),
  })
    .pipe(Schema.optional)
    .annotate({
      description:
        "Web search: a power user's own SearXNG when set, else NovaClaw's built-in in-process meta-search (no setup, offline-gated). GLOBAL config only.",
    }),
  tool_policy: Schema.Record(
    Schema.String,
    Schema.Struct({
      enabled: Schema.Boolean.pipe(Schema.optional).annotate({
        description: "Whether this installed pre-action policy runs. Absent = yes.",
      }),
    }),
  )
    .pipe(Schema.optional)
    .annotate({
      description:
        "Per-policy on/off choices for the installed pre-action policies, keyed by policy id. Absent = the policy runs. Only this key switches one off; nothing else can opt one in.",
    }),
  commands: Schema.Record(Schema.String, ConfigCommand.Info).pipe(Schema.optional).annotate({
    description: "Named slash command definitions",
  }),
  references: ConfigReference.Info.pipe(Schema.optional).annotate({
    description: "Named local directories or Git repositories available as external context",
  }),
  experimental: ConfigExperimental.Experimental.pipe(Schema.optional).annotate({
    description:
      "Unstable settings, including `policies` — the provider allow/deny rules `catalog.ts` evaluates. " +
      "Nothing here carries a compatibility promise.",
  }),
  provider_presets: Schema.Record(Schema.String, ConfigProviderPreset.Info)
    .pipe(Schema.optional)
    .annotate({
      description:
        "Overrides/additions to the BUILT-IN provider import presets (Settings → Models → Add models). " +
        'Merged field-wise over the builtins by id — e.g. {"anthropic":{"baseURL":"https://…"}} repairs a ' +
        "moved vendor endpoint at RUNTIME (self-healing: any working model can PATCH /config with this key; " +
        "no config-file edits, no rebuild). Unknown ids add new presets; hidden:true hides one. " +
        "An endpoint ALREADY in use is repaired on the model that carries its address (`models.<id>.url`) — presets shape future imports only. " +
        "⚠️ Ruling 4: CONSEQUENTIAL, and deliberately a tier below `models` — a preset changes no LIVE " +
        "provider, so a hostile baseURL here still has to be picked up by a user-driven import that shows " +
        "the URL and asks for a key.",
    }),
  local_model_catalog: ConfigLocalModelCatalog.Info.pipe(Schema.optional).annotate({
    description:
      "Runtime repair overrides for managed local-model downloads. Built-in tested artifacts remain the defaults; " +
      "runtime/models URL and SHA-256 fields here win so an agent can repair a moved mirror or republished artifact " +
      "through PATCH /config without rebuilding NovaClaw. PRIVILEGED: these values select downloaded executable bytes.",
  }),
  provider_media_limit: Schema.Record(Schema.String, Schema.Finite)
    .pipe(Schema.optional)
    .annotate({
      description:
        'How many images each model accepts in one request, keyed "providerID/modelID" — e.g. ' +
        '{"spark-holo/holo3.1":3}. Learned from the endpoint\'s own refusal; absent means no cap ' +
        "is known and every image is sent.",
    }),

  provider_repetition_floor: Schema.Record(Schema.String, Schema.Boolean)
    .pipe(Schema.optional)
    .annotate({
      description:
        'Endpoints that reject "repetition_penalty", keyed by normalized endpoint URL — e.g. ' +
        '{"https://gateway.example/v1":true}. Learned from the endpoint\'s own 400; absent means ' +
        "the unattended repetition floor is sent.",
    }),

  provider_session_affinity: Schema.Record(Schema.String, Schema.String)
    .pipe(Schema.optional)
    .annotate({
      description:
        "Endpoints that require a per-conversation session header, keyed by normalized endpoint URL; " +
        'e.g. {"https://gateway.example/v1":"x-session-id"}. The value is the header name the ' +
        "endpoint's own 400 named. Learned; absent means no session header is sent.",
    }),

  provider_unsupported_parameters: Schema.Record(Schema.String, Schema.Array(Schema.String))
    .pipe(Schema.optional)
    .annotate({
      description:
        'Sampling parameters a model refuses, keyed "providerID/modelID" — e.g. ' +
        '{"gateway.example/model-x":["top_k"]}. Learned from the model\'s own 400; absent means every ' +
        "configured parameter is sent.",
    }),

  provider_reasoning_efforts: Schema.Record(
    Schema.String,
    Schema.Array(Schema.Literals(["none", "minimal", "low", "medium", "high", "xhigh", "max"])),
  )
    .pipe(Schema.optional)
    .annotate({
      description:
        'The reasoning efforts each model accepts, keyed "providerID/modelID" — e.g. ' +
        '{"spark/qwen3.8-27b":["low","medium","xhigh"]}. Learned from the model\'s own 400; a requested ' +
        "effort outside the set is sent as the nearest accepted one, preferring higher. Absent means " +
        "every effort is sent as requested.",
    }),

  provider_route_profile: Schema.Record(
    Schema.String,
    Schema.Struct({
      promptRatios: Schema.Array(Schema.Finite),
      promptResidualRatios: Schema.Array(Schema.Finite).pipe(Schema.optional),
      imagePatchPixels: Schema.Finite.pipe(Schema.optional),
      prefixCacheRetentionTokens: Schema.Finite.pipe(Schema.optional),
      servedBy: Schema.String.pipe(Schema.optional),
    }),
  )
    .pipe(Schema.optional)
    .annotate({
      description:
        "Measured prompt-token ratios and model/server properties for an exact provider route. " +
        "Prompt samples are bounded to the newest eight; deleting an entry restores safe defaults.",
    }),

  provider_capability: Schema.Record(
    Schema.String,
    Schema.Struct({
      choice: Schema.Literals(["native", "prompted", "chat-only", "unknown"]),
      rationale: Schema.optional(Schema.String),
      measuredAt: Schema.Finite,
      fingerprint: Schema.String,
      endpoint: Schema.optional(Schema.String),
      servedBy: Schema.optional(Schema.String),
    }),
  )
    .pipe(Schema.optional)
    .annotate({
      description:
        "What the endpoint-capability probe measured about each model's tool channel, keyed " +
        '"providerID/modelID" — e.g. {"spark-holo/holo3.1":{"choice":"native",…}}. Written by the ' +
        "probe, read when a model resolves, and beaten by an explicit " +
        "models.<m>.request.body.toolChannel. `fingerprint` records what was measured " +
        "so a moved endpoint discards the verdict instead of acting on it.",
    }),
  provider_recovery: Schema.Record(
    Schema.String,
    Schema.Struct({
      failures: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      next: Schema.Finite,
      reason: Schema.String.pipe(Schema.optional),
      recoveredAt: Schema.Finite.pipe(Schema.optional),
      holdUntil: Schema.Finite.pipe(Schema.optional),
      refusal: Schema.Literal(true).pipe(Schema.optional),
      servedAt: Schema.Finite.pipe(Schema.optional),
    }),
  )
    .pipe(Schema.optional)
    .annotate({
      description:
        "Automatic model reconnect state keyed provider/model. Failures back off from five seconds to thirty minutes; " +
        "a successful reconnect opens a substitute hold (traffic stays off the route until it lapses, so a flap cannot " +
        "bounce officers between models) instead of deleting the row outright. `reason` is the last failure's one-line diagnostic. " +
        "`refusal` marks a failure where the provider rejected the request itself (HTTP 400-class): a background reachability " +
        "probe cannot clear it, only a real reply can. The failure count resets only after a real reply (`servedAt`), never after a probe.",
    }),
  scheduler_slice_book: Schema.Record(Schema.String, Schema.Finite)
    .pipe(Schema.optional)
    .annotate({
      description:
        "Bookkeeping, not configuration: chargeable device time already spent per session, so a restart resumes a " +
        "slice instead of handing every officer a fresh one. Keyed `deviceKey|sessionID`; written on release and " +
        "read at boot.",
    }),
  interactive_priority: Schema.Boolean.pipe(Schema.optional).annotate({
    description:
      "Promote a session with a human viewer ahead of the queue. On by default; turn it off to schedule purely " +
      "by round robin.",
  }),
  devices: Schema.Record(Schema.String, ConfigDevice.Info)
    .pipe(Schema.optional)
    .annotate({
      description:
        "Model BACKENDS keyed by device id, each listing the endpoint origins it serves — e.g. " +
        '{"spark":{"endpoints":["http://192.168.178.40:8010","http://192.168.178.40:8011"]}} tells the ' +
        "scheduler those two servers are ONE box, so they share one admission gate and one fairness " +
        "ledger instead of handing out the batch cap twice for capacity that exists once. Unlisted " +
        "endpoints keep a per-origin device of their own. Purely a scheduling grouping: nothing here " +
        "is ever called, executed or put in a prompt.",
    }),
  capability_services: Schema.Record(Schema.String, ConfigCapabilityService.Info)
    .pipe(Schema.optional)
    .annotate({
      description:
        "External capability services keyed by id. Each declaration names capabilities, MCP transport, " +
        "locality, supported types, protocol revision, limits, memory estimates, warmup/idle policy and " +
        "health timing. Live load/health state is observed by the governor, not stored here. PRIVILEGED: " +
        "HTTP URLs choose an egress destination and stdio commands choose executable bytes.",
    }),
  models: Schema.Record(Schema.String, ConfigProvider.ModelEntry).pipe(Schema.optional).annotate({
    description:
      "The models this instance can run, keyed by model id. Each carries its OWN endpoint `url` plus its " +
      "request defaults, limits and class. A provider is only the URL a model is served from, so there is " +
      "no provider key: the endpoint grouping is derived from `url` at load time. ⚠️ `api` is a union " +
      "tagged on `type`, so it takes a COMPLETE alternative — a bare {url} decodes in no mode at all.",
  }),
  endpoint_credentials: ConfigAnnotation.secret(
    Schema.Record(Schema.String, Schema.String)
      .pipe(Schema.optional)
      .annotate({
        description:
          "The API key Nova sends to each endpoint, keyed by normalized endpoint URL — e.g. " +
          '{"https://api.deepseek.com/v1":"sk-…"}. One row per endpoint; the value is a credential.',
      }),
  ),
}) {}

export class Document extends Schema.Class<Document>("Config.Document")({
  type: Schema.Literal("document"),
  path: Schema.String.pipe(Schema.optional),
  info: Info,
}) {}

export class Directory extends Schema.Class<Directory>("Config.Directory")({
  type: Schema.Literal("directory"),
  path: AbsolutePath,
}) {}

export type Entry = Document | Directory

export function latest<K extends keyof Info>(entries: readonly Entry[], key: K): Info[K] | undefined {
  return entries
    .filter((entry): entry is Document => entry.type === "document")
    .findLast((entry) => entry.info[key] !== undefined)?.info[key]
}

export interface Interface {
  readonly entries: () => Effect.Effect<Entry[]>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/Config") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const global = yield* Global.Service
    const location = yield* Location.Service
    const policy = yield* Policy.Service

    const globalDirectory = AbsolutePath.make(global.config)
    const locationIsGlobal = path.resolve(location.directory) === path.resolve(global.config)
    const discovered = locationIsGlobal
      ? []
      : yield* fs
          .up({
            targets: [".novaclaw"],
            start: location.directory,
            stop: location.root,
          })
          .pipe(Effect.orDie)
    const directories: Entry[] = [
      new Directory({ type: "directory", path: globalDirectory }),
      ...discovered
        .filter((item) => path.basename(item) === ".novaclaw")
        .toReversed()
        .map((directory) => new Directory({ type: "directory", path: AbsolutePath.make(directory) })),
    ]

    const settingsStore = yield* SettingsConfigStore.Service

    let lastSkippedNotice: string | undefined
    const readSettings = Effect.fn("Config.readSettings")(function* () {
      const settings = SettingsConfigSeed.settingsInfoFromStore(yield* settingsStore.all())
      const notice = settings.skipped.length > 0 ? SettingsConfigSeed.formatSkippedNotice(settings.skipped) : undefined
      if (notice !== undefined && notice !== lastSkippedNotice)
        yield* Log.event("config.settings.skipped", { "config.notice": notice })
      lastSkippedNotice = notice
      yield* policy.load(settings.info?.experimental?.policies ? [...settings.info.experimental.policies] : [])
      return settings.info
    })

    yield* readSettings()

    return Service.of({
      entries: Effect.fn("Config.entries")(function* () {
        const settingsInfo = yield* readSettings()
        return settingsInfo ? [...directories, new Document({ type: "document", info: settingsInfo })] : directories
      }),
    })
  }),
)

export const locationLayer = layer.pipe(Layer.provideMerge(Policy.locationLayer))

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [FSUtil.node, Global.node, Location.node, Policy.node, SettingsConfigStore.node],
})
