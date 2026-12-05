export * as RecipeTool from "./recipe"

import path from "node:path"
import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { Access } from "../access"
import { Global } from "../global"
import { Recipe } from "../recipe"
import { RecipeOfficers } from "@novaclaw/schema/recipe-officer"
import { RecipeBuiltin } from "../recipe-builtin"
import { displayPath } from "../util/path"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "recipe"

const ListOp = Schema.Struct({ op: Schema.Literal("list") })

const ReadOp = Schema.Struct({
  op: Schema.Literal("read"),
  slug: Schema.String.annotate({ description: "Folder name from list" }),
})

const SaveOp = Schema.Struct({
  op: Schema.Literal("save"),
  name: Schema.String.annotate({
    description: "Plain-words title",
  }),
  prompt: Schema.String.annotate({
    description:
      "Recipe itself: readable prose of intent and acceptance test; no code, settings or local install paths",
  }),
  description: Schema.String.pipe(Schema.optional).annotate({
    description: "One line beside title in list",
  }),
  officers: RecipeOfficers.pipe(Schema.optional).annotate({
    description:
      "Officer jobs and custom nudges; deployment hires Manager under Nova, these officers under Manager",
  }),
  needs: Schema.Array(Schema.String)
    .pipe(Schema.optional)
    .annotate({
      description:
        'Host capabilities needed, short checkable facts, e.g. ["a C compiler"]; states needs, grants nothing',
    }),
  produces: Schema.Array(Schema.String)
    .pipe(Schema.optional)
    .annotate({
      description:
        'Files finished cook leaves in folder, e.g. ["clean.csv"]; checked after cook, reported WORKING or NOT WORKING. ' +
        "Plain names only, no paths or commands; only files prompt asks for, else healthy runs report broken",
    }),
  slug: Schema.String.pipe(Schema.optional).annotate({
    description: "Existing recipe folder to replace; omit to create",
  }),
})

export const Input = Schema.Union([ListOp, ReadOp, SaveOp])

export const Output = Schema.Struct({
  op: Schema.Literals(["list", "read", "save"]),
  slug: Schema.String.pipe(Schema.optional),
  message: Schema.String,
})
export type Output = typeof Output.Type

export const description =
  "Author and read recipes: versioned recipe.json intent plus assets, cooked fresh later by agent; no code or settings. " +
  "Ops: list (all recipes), read (by slug), save (new; slug replaces existing). " +
  "Save returns folder; put assets there with write. Document has version: 1; may define officer jobs and nudges, Manager coordinates deployment"


const oneLine = (text: string) => text.replaceAll(/\s+/g, " ").trim()

export const formatList = (recipes: readonly Recipe.Recipe[]): string => {
  if (recipes.length === 0)
    return 'No recipes on this install yet. Write one with {"op":"save","name":"…","prompt":"…"}.'
  return recipes
    .map((recipe) => {
      const parts = [`${recipe.slug} · ${recipe.name}`]
      if (recipe.description) parts.push(`— ${oneLine(recipe.description)}`)
      if (recipe.builtin) parts.push("[shipped example]")
      if (recipe.assets.length > 0) parts.push(`(assets: ${recipe.assets.join(", ")})`)
      return parts.join(" ")
    })
    .join("\n")
}

export const formatOne = (recipe: Recipe.Recipe, folder: string): string =>
  [
    `# ${recipe.name} (${recipe.slug})`,
    recipe.description ? `${recipe.description}` : undefined,
    `Folder: ${displayPath(folder)}`,
    recipe.assets.length > 0 ? `Assets: ${recipe.assets.join(", ")}` : "Assets: none",
    recipe.builtin ? "This is a shipped example — replacing it changes what every future run of it does." : undefined,
    "",
    recipe.prompt,
  ]
    .filter((line) => line !== undefined)
    .join("\n")

export const collisionMessage = (title: string, slug: string) =>
  `A recipe named "${title}" already exists (slug "${slug}"), and nothing was written. ` +
  `To REPLACE it: {"op":"save","slug":"${slug}","name":"${title}","prompt":"…"}. ` +
  `To keep both: choose a different name.`

export const savedMessage = (recipe: Recipe.Recipe, folder: string, replaced: boolean) =>
  `${replaced ? "Replaced" : "Saved"} recipe "${recipe.name}" (slug "${recipe.slug}"). ` +
  `Its folder is ${displayPath(folder)} — put any assets it needs there. ` +
  `Frontmatter you did not write is preserved on every save.`

const failure = (message: string) => new ToolFailure({ message })

export const metadata = { description, input: Input, output: Output } as const

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const access = yield* Access.Service
    const root = Recipe.rootIn((yield* Global.Service).data)
    const options = { root }

    yield* tools
      .register({
        [name]: Tool.withDeferred(
          Tool.make({
            ...metadata,
            toModelOutput: ({ output }) => [{ type: "text", text: output.message }],
            execute: (input, context) =>
              Effect.gen(function* () {
                switch (input.op) {
                  case "list": {
                    const recipes = yield* Effect.tryPromise({
                      try: () => Recipe.list({ ...options, builtinSlugs: RecipeBuiltin.BUILTIN_SLUGS }),
                      catch: (error) => failure(`Unable to list recipes: ${String(error)}`),
                    })
                    return { op: "list" as const, message: formatList(recipes) }
                  }

                  case "read": {
                    const slug = input.slug.trim()
                    const recipe = yield* Effect.tryPromise({
                      try: () => Recipe.read(slug, { ...options, builtinSlugs: RecipeBuiltin.BUILTIN_SLUGS }),
                      catch: (error) => failure(`Unable to read recipe "${slug}": ${String(error)}`),
                    })
                    if (!recipe) {
                      const known = yield* Effect.tryPromise({
                        try: () => Recipe.list(options),
                        catch: () => failure(`No recipe named "${slug}".`),
                      })
                      return yield* failure(
                        `No recipe named "${slug}". Available: ${known.map((one) => one.slug).join(", ") || "(none)"}`,
                      )
                    }
                    return {
                      op: "read" as const,
                      slug: recipe.slug,
                      message: formatOne(recipe, path.join(root, recipe.slug)),
                    }
                  }

                  case "save": {
                    const title = input.name.trim()
                    const requested = input.slug?.trim()
                    const slug = requested || Recipe.slugify(title)
                    if (!Recipe.isValidSlug(slug))
                      return yield* failure(
                        requested
                          ? `"${requested}" is not a usable recipe folder name: lowercase letters, numbers, ` +
                              `- and _ only, starting with a letter or number.`
                          : `"${title}" does not reduce to a usable folder name. Give it a title with some ` +
                              `letters or numbers in it, or pass an explicit slug.`,
                      )
                    const existing = yield* Effect.tryPromise({
                      try: () => Recipe.read(slug, options),
                      catch: (error) => failure(`Unable to check for an existing recipe: ${String(error)}`),
                    })
                    if (existing && !requested) return yield* failure(collisionMessage(title, slug))
                    yield* access.check({
                      sessionID: context.sessionID,
                      agent: context.agent,
                      need: "privileged",
                      subjects: [`saving the shared recipe "${slug}"`],
                    })

                    const saved = yield* Effect.tryPromise({
                      try: () =>
                        Recipe.save(
                          {
                            slug,
                            name: title,
                            ...(input.description ? { description: input.description } : {}),
                            ...(input.needs ? { needs: input.needs } : {}),
                            ...(input.produces ? { produces: input.produces } : {}),
                            ...(input.officers ? { officers: input.officers } : {}),
                            prompt: input.prompt,
                          },
                          options,
                        ),
                      catch: (error) =>
                        failure(`The recipe was NOT saved: ${error instanceof Error ? error.message : String(error)}`),
                    })
                    return {
                      op: "save" as const,
                      slug: saved.slug,
                      message: savedMessage(saved, path.join(root, saved.slug), existing !== undefined),
                    }
                  }
                }
              }).pipe(Effect.mapError(Tool.absorb("Recipe tool failed"))),
          }),
        ),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/recipe",
  layer,
  deps: [ToolRegistry.node, Global.node, Access.node],
})
