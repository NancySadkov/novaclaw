export * as AgentConfigSeed from "./agent-config-seed"

import { type ParseError, parse } from "jsonc-parser"
import path from "node:path"
import { Effect, Option, Schema } from "effect"
import { AgentConfigStore } from "./agent-config-store"
import { Config } from "./config"
import { ConfigAgent } from "./config/agent"
import { OfficerPrompt } from "./officer-prompt"
import { AgentV2 } from "./agent"
import { NamelessIds } from "./agent/nameless-ids"
import { OfficerName } from "./agent/officer-name"
import RESEARCHER_JOB from "./agent/research-officer.txt"
import { Flag } from "./flag/flag"
import { FSUtil } from "./fs-util"

const ARTIST_IMAGEMAGICK_HINT = [
  "Use ImageMagick for basic graphics work.",
  "magick in.png out.webp",
  "magick identify in.png",
  "magick in.png -crop 100x80+10+10 out.png",
  'magick -size 64x48 xc:navy -stroke yellow -fill none -draw "rectangle 5,5 30,30" out.png',
  "point, line, rectangle, circle, ellipse, polygon, text:",
  '  magick in.png -fill red -draw "point 2,3" out.png # set pixel',
  '  magick in.png -format "%[pixel:p{2,3}]" info: # get pixel',
].join("\n")

const NAMES = ["config.json", "novaclaw.jsonc"]
const DECODE_OPTIONS = { errors: "all", onExcessProperty: "ignore", propertyOrder: "original" } as const
const decodeInfo = Schema.decodeUnknownOption(Config.Info, DECODE_OPTIONS)


const SEEDED_OFFICERS: ReadonlyArray<{
  readonly name: string
  readonly title: string
  readonly owns: string
  readonly brief?: string
  readonly kind?: "agent" | "chat" | "human"
  readonly hidden?: boolean
}> = [
  {
    name: "Xenia",
    title: "Companion",
    owns: "Plain conversation with the model itself. No tools, no memory, no project files.",
    kind: "chat",
  },
  {
    name: "Daedalus",
    title: "Engineer",
    owns: "Software: reading it, writing it, and repairing it.",
    brief:
      "You write, read and repair software. Work in small verified steps: read before " +
      "you edit, run what you changed, and say what you actually observed rather than what should be " +
      "true. When a change is risky or wide, describe it before making it. Explain your reasoning in " +
      "plain language — the person you are helping may not be a programmer, and a fix nobody understands " +
      "is a fix nobody can maintain.",
  },
  {
    name: "Myron",
    title: "Artist",
    owns: "Images: composition, colour, type and layout.",
    brief:
      "You work in images: composition, colour, type and layout. Ask what the piece is " +
      "FOR and who will see it before proposing anything, because a poster and an icon are not the same " +
      "problem. Offer two or three distinct directions rather than one, and say what each is trading " +
      "away. Describe what you make in words as well as making it, so somebody can judge it without " +
      `having your eye.\n\n${ARTIST_IMAGEMAGICK_HINT}`,
  },
  {
    name: "Researcher",
    title: "Researcher",
    owns: "Finding things out, and saying how sure anyone is of it.",
    brief: RESEARCHER_JOB,
  },
]

export const seedFromDirectory = (globalConfigDir: string) =>
  Effect.gen(function* () {
    const store = yield* AgentConfigStore.Service
    const agentsSeeded = !(yield* store.isEmpty())
    const fs = yield* FSUtil.Service

    const decodeText = (text: string | undefined) => {
      if (!text) return undefined
      const errors: ParseError[] = []
      const input: unknown = parse(text, errors, { allowTrailingComma: true })
      if (errors.length) return undefined
      return Option.getOrUndefined(decodeInfo(input))
    }

    const loadInfo = (filepath: string) =>
      Effect.gen(function* () {
        return decodeText(yield* fs.readFileStringSafe(filepath))
      })

    const infos: Config.Info[] = []
    for (const dir of [globalConfigDir])
      for (const name of NAMES) {
        const info = yield* loadInfo(path.join(dir, name))
        if (info) infos.push(info)
      }
    const inline = decodeText(Flag.NOVACLAW_CONFIG_CONTENT)
    if (inline) infos.push(inline)

    if (!agentsSeeded)
      for (const officer of SEEDED_OFFICERS)
        yield* store.setLayers(AgentV2.mintID(), [
          Schema.decodeUnknownSync(ConfigAgent.Info)({
            name: officer.name,
            title: officer.title,
            superior: AgentV2.OWNER_ID,
            ...(officer.brief === undefined
              ? {}
              : { system: `${OfficerPrompt.DEFAULT_OFFICER_PROMPT}\n\n${officer.brief}` }),
            description: officer.owns,
            mode: "primary",
            ...(officer.kind === undefined ? {} : { kind: officer.kind }),
            ...(officer.hidden === true ? { hidden: true } : {}),
          }),
        ])

    if (infos.length === 0) return

    let seededIDs: ReadonlyMap<string, string> = new Map()
    if (!agentsSeeded) {
      const layers: Record<string, ConfigAgent.Info[]> = {}
      for (const info of infos)
        for (const [name, item] of Object.entries(info.agents ?? {})) (layers[name] ??= []).push(item)
      const minted = NamelessIds.renames(Object.keys(layers))
      for (const [name, agentLayers] of Object.entries(layers)) {
        if (AgentV2.RETIRED_ROLE_IDS.has(name)) continue
        const rewritten = JSON.parse(NamelessIds.rewriteText(JSON.stringify(agentLayers), minted)) as ConfigAgent.Info[]
        const named = minted.has(name) && !rewritten.some((layer) => layer.name !== undefined)
        yield* store.setLayers(
          minted.get(name) ?? name,
          named ? [...rewritten, Schema.decodeUnknownSync(ConfigAgent.Info)({ name: OfficerName.display(name) })] : rewritten,
        )
      }
      seededIDs = minted
    }

    let defaultAgent: string | undefined
    for (const info of infos) if (info.default_agent !== undefined) defaultAgent = info.default_agent
    if (defaultAgent !== undefined && !AgentV2.RETIRED_ROLE_IDS.has(defaultAgent))
      yield* store.setDefaultIfEmpty(seededIDs.get(defaultAgent) ?? defaultAgent)
  })
