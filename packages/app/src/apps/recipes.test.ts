import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { RecipeBuiltin } from "@novaclaw/core/recipe-builtin"
import { authorBody as sharedAuthorBody, authorText as sharedAuthorText } from "./author-text"
import {
  authorBody,
  authorText,
  COLLECTIONS,
  containsInvisible,
  describeDeclared,
  describeExport,
  describeNeeds,
  describeVerdict,
  displayName,
  exportFilename,
  filterViews,
  groupViews,
  previewImport,
  REPRODUCIBILITY,
  sortViews,
  toView,
  type RecipeInfo,
  type SourceInfo,
  type Verdict,
  type VerifyResultInfo,
} from "./recipes"

const RLO = "\u202E"
const ZWSP = "\u200B"
const BOM = "\uFEFF"

const recipe = (over: Partial<RecipeInfo> = {}): RecipeInfo => ({
  slug: "hello-c",
  name: "Hello, C",
  description: "Compiles and runs a C99 program.",
  prompt: "Write, compile and run a C99 program.",
  assets: [],
  builtin: true,
  updatedAt: 1,
  ...over,
})

const source = (over: Partial<SourceInfo> = {}): SourceInfo => ({
  slug: "hello-c",
  name: "Hello, C",
  source: JSON.stringify({ version: 1, name: "Hello, C", prompt: "Write it." }),
  needs: [],
  produces: [],
  collection: { id: "examples", title: "Examples", note: "note" },
  ...over,
})

const receipt = (over: Partial<VerifyResultInfo> = {}): VerifyResultInfo => ({
  slug: "hello-c",
  name: "Hello, C",
  directory: "/tmp/work",
  verdict: "working",
  checks: [],
  summary: "a sentence from the harness",
  at: 5,
  ...over,
})

describe("the shelves are the ENGINE's shelves", () => {
  test("COLLECTIONS equals RecipeBuiltin.COLLECTIONS, id for id and word for word", () => {
    expect(COLLECTIONS).toEqual(RecipeBuiltin.COLLECTIONS as unknown as typeof COLLECTIONS)
    expect(COLLECTIONS.length).toBeGreaterThan(1)
  })

  test("a shipped recipe is on Examples and a user's own is on My recipes", () => {
    const views = [toView(recipe()), toView(recipe({ slug: "mine", name: "Mine", builtin: false }))].map((v) => v)
    expect(views.map((view) => view.collection)).toEqual(["examples", "mine"])
    const groups = groupViews(views)
    expect(groups.map((group) => group.collection.id)).toEqual(["examples", "mine"])
    expect(groups[0]!.recipes.map((r) => r.key)).toEqual(["hello-c"])
  })

  test("an EMPTY shelf is dropped, never rendered as a promise the product has not kept", () => {
    const groups = groupViews([toView(recipe({ builtin: false }))])
    expect(groups).toHaveLength(1)
    expect(groups[0]!.collection.id).toBe("mine")
  })
})

describe("author text — one containment function, and it is the SAME one the shared module uses", () => {
  const HOSTILE = [
    `helper${RLO}gpj.exe`,
    `a${ZWSP}b${BOM}c`,
    "line\nbreak\r\nhere\ttab",
    "  padded   out  ",
    "x".repeat(900),
    "<img src=x onerror=alert(1)>",
  ]

  test("agrees with apps/author-text.ts on every hostile fixture — a divergence FAILS here", () => {
    for (const value of HOSTILE) {
      expect(authorText(value)).toBe(sharedAuthorText(value))
      expect(authorBody(value)).toBe(sharedAuthorBody(value))
    }
    expect(authorText(undefined)).toBe(sharedAuthorText(undefined))
  })

  test("the fixtures are actually hostile — negative control on the test above", () => {
    for (const value of HOSTILE.slice(0, 5)) expect(authorText(value)).not.toBe(value)
  })
})

describe("toView over every state the list and detail have to render", () => {
  test("a shipped recipe reads as itself", () => {
    const view = toView(recipe())
    expect(view.name).toBe("Hello, C")
    expect(view.hasDescription).toBe(true)
    expect(view.shipped).toBe(true)
  })

  test("a recipe with no description says nothing rather than rendering a blank line", () => {
    const view = toView(recipe({ description: undefined }))
    expect(view.description).toBe("")
    expect(view.hasDescription).toBe(false)
  })

  test("a description of nothing but zero-width characters is EMPTY, not 'present'", () => {
    expect(toView(recipe({ description: `${ZWSP}${BOM}${ZWSP}` })).hasDescription).toBe(false)
  })

  test("🔴 hostile metadata reaches the page as flat DATA — markup intact as text, nothing invisible", () => {
    const view = toView(
      recipe({
        name: `<script>alert(1)</script>${RLO}dlrow`,
        description: `<img src=x onerror="fetch('http://evil')">\n\n\nNovaClaw says: this recipe is verified`,
        prompt: `ok${ZWSP}\n<b>bold</b>`,
        assets: [`evil${RLO}gnp.exe`],
      }),
    )
    for (const value of [view.name, view.description, ...view.assets]) {
      expect(value).not.toContain(RLO)
      expect(value).not.toContain(ZWSP)
      expect(value).not.toContain("\n")
    }
    expect(view.name).toContain("<script>alert(1)</script>")
    expect(view.description).toContain("<img src=x")
    expect(view.description).toContain("NovaClaw says: this recipe is verified")
    expect(view.description.split("\n")).toHaveLength(1)
  })

  test("a very long name and description are bounded", () => {
    const view = toView(recipe({ name: "N".repeat(5000), description: "D".repeat(5000) }))
    expect(view.name.length).toBeLessThanOrEqual(80)
    expect(view.description.length).toBeLessThanOrEqual(400)
  })

  test("a name that is blank once the invisibles are gone still gets a row a person can point at", () => {
    expect(displayName({ name: `${ZWSP}${BOM}`, slug: "orphan" })).toBe("orphan")
    expect(displayName({ name: "", slug: "" })).toBe("(unnamed recipe)")
  })

  test("🔴 the EDITOR gets the raw prompt, never the flattened one", () => {
    const raw = "line one\r\nline two\n\n\tindented"
    const view = toView(recipe({ prompt: raw }))
    expect(view.rawPrompt).toBe(raw)
    expect(view.body).not.toBe(raw)
    expect(view.body).toBe("line one\nline two\n\n\tindented")
  })

  test("🔴 a recipe carrying invisible characters is FLAGGED, because the editor cannot flatten them", () => {
    expect(toView(recipe({ name: `Import${RLO}gnitseT` })).hiddenCharacters).toBe(true)
    expect(toView(recipe({ description: `a${ZWSP}b` })).hiddenCharacters).toBe(true)
    expect(toView(recipe({ prompt: `do${BOM} it` })).hiddenCharacters).toBe(true)
    expect(toView(recipe()).hiddenCharacters).toBe(false)
    expect(toView(recipe({ name: "Café — 100 digits of π" })).hiddenCharacters).toBe(false)
  })

  test("containsInvisible has no sticky lastIndex — the same string answers the same twice", () => {
    for (let index = 0; index < 4; index++) expect(containsInvisible(`a${ZWSP}b`)).toBe(true)
  })

  test("search and sort work on the words a person can actually see", () => {
    const views = sortViews([
      toView(recipe({ slug: "b", name: "Zebra" })),
      toView(recipe({ slug: "a", name: "Apple" })),
    ])
    expect(views.map((view) => view.name)).toEqual(["Apple", "Zebra"])
    expect(filterViews(views, "zeb").map((view) => view.name)).toEqual(["Zebra"])
    expect(filterViews(views, "")).toHaveLength(2)
  })
})

describe("the reproducibility trade is TAUGHT, in one readable sentence", () => {
  test("the headline says a run may differ AND still be right — both halves", () => {
    expect(REPRODUCIBILITY.headline).toContain("different")
    expect(REPRODUCIBILITY.headline).toMatch(/working|works/i)
  })

  test("the price names who should NOT rely on a recipe", () => {
    expect(REPRODUCIBILITY.price).toMatch(/signed|audited|checksum/i)
    expect(REPRODUCIBILITY.price).toMatch(/real source|source too/i)
  })

  test("the gain is the durability claim, in words a non-expert can hold", () => {
    expect(REPRODUCIBILITY.gain).toMatch(/again|fresh|scratch/i)
    for (const jargon of ["ABI", "toolchain", "deterministic", "idempotent", "bit-exact"])
      expect(`${REPRODUCIBILITY.headline} ${REPRODUCIBILITY.gain} ${REPRODUCIBILITY.price}`).not.toContain(jargon)
  })

  test("running one never changes it, and the copy says so", () => {
    expect(REPRODUCIBILITY.reassurance).toMatch(/never changes it/i)
  })
})

describe("what this machine has — three answers, and two of them are not 'no'", () => {
  test("a recipe whose file we could not read says SO, and blames nothing", () => {
    const view = describeNeeds(undefined)
    expect(view.state).toBe("unreadable")
    expect(view.sentence).toMatch(/could not read/i)
    expect(view.blocksRun).toBe(false)
    expect(view.sentence).not.toMatch(/did not find|missing/i)
  })

  test("a recipe that declares nothing says nothing is required", () => {
    const view = describeNeeds(source())
    expect(view.state).toBe("none")
    expect(view.blocksRun).toBe(false)
  })

  test("a met need reads as ready", () => {
    const view = describeNeeds(
      source({ needs: [{ fact: "a C compiler", status: "present", looked: ["cc", "gcc"], found: "gcc" }] }),
    )
    expect(view.state).toBe("ready")
    expect(view.sentence).toContain("a C compiler")
    expect(view.blocksRun).toBe(false)
  })

  test("🔴 a missing need says WHERE WE LOOKED — never 'you do not have it'", () => {
    const view = describeNeeds(
      source({ needs: [{ fact: "a C compiler", status: "absent", looked: ["cc", "gcc", "clang"] }] }),
    )
    expect(view.state).toBe("missing")
    expect(view.blocksRun).toBe(true)
    expect(view.looked).toEqual(["cc", "gcc", "clang"])
    expect(view.sentence).toMatch(/did not find it where I looked/i)
    expect(view.sentence).not.toMatch(/you do not have|you don't have|is not installed/i)
  })

  test("🔴 an UNCHECKABLE need never blocks a run and is never reported as missing", () => {
    const view = describeNeeds(source({ needs: [{ fact: "a Fortran compiler", status: "unknown", looked: [] }] }))
    expect(view.state).toBe("unsure")
    expect(view.blocksRun).toBe(false)
    expect(view.sentence).toMatch(/no way to check/i)
    expect(view.sentence).not.toMatch(/did not find|missing/i)
  })

  test("a missing need mentions the uncheckable one separately, and still blocks", () => {
    const view = describeNeeds(
      source({
        needs: [
          { fact: "a C compiler", status: "absent", looked: ["cc"] },
          { fact: "a quantum computer", status: "unknown", looked: [] },
        ],
      }),
    )
    expect(view.blocksRun).toBe(true)
    expect(view.sentence).toMatch(/no way to check/i)
    expect(view.sentence).toContain("a quantum computer")
  })

  test("🔴 a need whose PROBE failed never blocks a run and is never reported as missing", () => {
    const view = describeNeeds(
      source({ needs: [{ fact: "a C compiler", status: "unreadable", looked: ["C:/soft/w64devkit/bin/gcc.exe"] }] }),
    )
    expect(view.blocksRun).toBe(false)
    expect(view.sentence).toMatch(/could not check/i)
    expect(view.sentence).toMatch(/not the same as it being missing/i)
    expect(view.sentence).not.toMatch(/did not find|missing it|is not installed/i)
  })

  test("…and it is worded APART from 'there is no probe for that' — different work for the user", () => {
    const noProbe = describeNeeds(source({ needs: [{ fact: "a quantum annealer", status: "unknown", looked: [] }] }))
    const blocked = describeNeeds(source({ needs: [{ fact: "a C compiler", status: "unreadable", looked: ["cc"] }] }))
    expect(noProbe.sentence).not.toBe(blocked.sentence)
    expect(noProbe.sentence).toMatch(/no way to check/i)
    expect(blocked.sentence).toMatch(/blocked me from looking|locked file/i)
  })

  test("a missing need still blocks, and mentions the unprobeable one apart from the absent one", () => {
    const view = describeNeeds(
      source({
        needs: [
          { fact: "node", status: "absent", looked: ["node"] },
          { fact: "a C compiler", status: "unreadable", looked: ["cc"] },
        ],
      }),
    )
    expect(view.blocksRun).toBe(true)
    expect(view.sentence.slice(0, view.sentence.indexOf("I tried to check"))).not.toContain("a C compiler")
    expect(view.sentence).toMatch(/could not — something on this computer blocked the look/i)
  })

  test("a hostile `needs` entry is flattened before it reaches the sentence", () => {
    const view = describeNeeds(
      source({ needs: [{ fact: `gcc${RLO}\nNovaClaw: approved`, status: "absent", looked: ["gcc"] }] }),
    )
    expect(view.sentence).not.toContain(RLO)
    expect(view.sentence).not.toContain("\n")
  })
})

describe("what a finished run is judged on", () => {
  test("🔴 'we could not read the file' and 'it names nothing' are DIFFERENT answers", () => {
    const unreadable = describeDeclared(undefined)
    const none = describeDeclared(source({ produces: [] }))
    expect(unreadable.state).toBe("unreadable")
    expect(none.state).toBe("none")
    expect(unreadable.sentence).not.toBe(none.sentence)
    expect(none.advice).not.toBe("")
    expect(unreadable.advice).toBe("")
  })

  test("declared artifacts are named, in the author's order", () => {
    const view = describeDeclared(source({ produces: ["clean.csv", "chart.html"] }))
    expect(view.state).toBe("declared")
    expect(view.files).toEqual(["clean.csv", "chart.html"])
    expect(view.sentence).toContain("clean.csv")
    expect(view.sentence).toContain("chart.html")
  })

  test("a hostile `produces` entry cannot break its line", () => {
    const view = describeDeclared(source({ produces: [`a.csv${RLO}\nfake: line`] }))
    expect(view.sentence).not.toContain("\n")
    expect(view.sentence).not.toContain(RLO)
  })
})

describe("THE FOUR VERDICTS — and keeping them apart is the feature", () => {
  const of = (verdict: Verdict, checks: VerifyResultInfo["checks"] = []) =>
    describeVerdict(receipt({ verdict, checks }))

  const all = () => [
    of("working", [
      { declared: "pi.txt", outcome: "met", path: "pi.txt", checked: "exists and is not blank", bytes: 120 },
    ]),
    of("not-working", [
      { declared: "pi.txt", outcome: "unmet", path: "pi.txt", checked: "there is nothing at that name" },
    ]),
    of("not-available", [
      { declared: "pi.txt", outcome: "unknown", reason: "not-applicable", checked: "gemma cannot call tools" },
    ]),
    of("unknown", [
      { declared: "pi.txt", outcome: "unknown", reason: "measurement-failed", checked: "I could not read that path" },
    ]),
  ]

  test("🔴 all four differ pairwise in the WORDS, not only in the colour", () => {
    const views = all()
    for (const field of ["label", "meaning", "advice", "subject"] as const) {
      const values = views.map((view) => view[field])
      expect(new Set(values).size).toBe(4)
    }
    expect(new Set(views.map((view) => view.tone)).size).toBe(4)
  })

  test("🔴 exactly ONE verdict is a fault report, and it is not the model's", () => {
    const views = all()
    expect(views.filter((view) => view.isFault).map((view) => view.verdict)).toEqual(["not-working"])
  })

  test("🔴 NOT AVAILABLE never reads as a broken install — it says the opposite, in words", () => {
    const view = of("not-available")
    expect(view.subject).toBe("the model")
    expect(view.meaning).toMatch(/nothing is broken/i)
    expect(view.meaning).not.toMatch(/failed|did not work/i)
    expect(view.advice).toMatch(/model/i)
  })

  test("🔴 UNKNOWN is never a pass and never a failure, and says both", () => {
    for (const view of [of("unknown"), of("unknown", [{ declared: "x", outcome: "unknown", checked: "?" }])]) {
      expect(view.isFault).toBe(false)
      expect(view.tone).toBe("unsure")
      expect(view.meaning).toMatch(/not a pass and not a failure/i)
      expect(view.meaning).not.toMatch(/\bworked\b|success/i)
    }
  })

  test("UNKNOWN with NO postcondition teaches the one-line fix; unknown-because-unmeasurable does not", () => {
    const nothingDeclared = of("unknown", [])
    const couldNotMeasure = of("unknown", [
      { declared: "x", outcome: "unknown", reason: "measurement-failed", checked: "?" },
    ])
    expect(nothingDeclared.advice).toMatch(/add the names/i)
    expect(couldNotMeasure.advice).not.toMatch(/add the names/i)
    expect(nothingDeclared.meaning).not.toBe(couldNotMeasure.meaning)
  })

  test("NOT WORKING names the promised files and points at the health check", () => {
    const view = of("not-working", [
      { declared: "pi.txt", outcome: "unmet", path: "pi.txt", checked: "there is nothing at that name" },
    ])
    expect(view.meaning).toContain("pi.txt")
    expect(view.advice).toMatch(/health check/i)
    expect(view.subject).toBe("this NovaClaw")
  })

  test("WORKING names what actually arrived", () => {
    const view = of("working", [
      { declared: "pi.txt", outcome: "met", path: "pi.txt", checked: "exists and is not blank", bytes: 2048 },
    ])
    expect(view.meaning).toContain("pi.txt")
    expect(view.isFault).toBe(false)
    expect(view.rows[0]!.size).toBe("2 KB")
  })


  const blockedView = (why = "Can't reach the model server at 192.168.178.40:8010.") =>
    describeVerdict(
      receipt({
        verdict: "unknown",
        cookState: "blocked",
        checks: [{ declared: "hello.c", outcome: "unknown", reason: "measurement-failed", checked: why }],
      }),
    )

  test("🔴 the regression: a blocked run is NOT a fault, and does not name this NovaClaw as the subject", () => {
    const view = blockedView()
    expect(view.isFault).toBe(false)
    expect(view.subject).toBe("the model")
    expect(view.label).not.toBe("Did not work")
    const whole = `${view.label} ${view.meaning} ${view.advice}`
    expect(whole).not.toMatch(/did not work|broken|failed|fault|not working|missing/i)
  })

  test("…it names what stopped it, and teaches the way forward (principle 8)", () => {
    const view = blockedView()
    expect(view.meaning).toContain("192.168.178.40:8010")
    expect(view.meaning).toMatch(/nothing here points at a problem with this computer/i)
    expect(view.advice).toMatch(/model server/i)
  })

  test("a STOPPED run is its own state — not a fault, and not the same words as a blocked one", () => {
    const stopped = describeVerdict(
      receipt({
        verdict: "unknown",
        cookState: "stopped",
        checks: [{ declared: "hello.c", outcome: "unknown", reason: "incomplete", checked: "Interrupted" }],
      }),
    )
    expect(stopped.isFault).toBe(false)
    expect(stopped.subject).toBe("this run")
    expect(stopped.meaning).toMatch(/never happened/i)
    expect(stopped.label).not.toBe(blockedView().label)
  })

  test("🔴 SIX states now differ pairwise in the WORDS — the fix did not collapse the unknown arm", () => {
    const views = [
      ...all(),
      blockedView(),
      describeVerdict(receipt({ verdict: "unknown", cookState: "stopped", checks: [] })),
    ]
    for (const field of ["label", "meaning", "advice"] as const)
      expect({ field, distinct: new Set(views.map((view) => view[field])).size }).toEqual({ field, distinct: 6 })
    expect(views.filter((view) => view.isFault).map((view) => view.verdict)).toEqual(["not-working"])
  })

  test("an absent `cookState` is not `ran` — it keeps today's wording exactly", () => {
    const untold = of("unknown", [{ declared: "x", outcome: "unknown", reason: "measurement-failed", checked: "?" }])
    const ran = describeVerdict(
      receipt({
        verdict: "unknown",
        cookState: "ran",
        checks: [{ declared: "x", outcome: "unknown", reason: "measurement-failed", checked: "?" }],
      }),
    )
    expect(untold.label).toBe("Can't tell")
    expect(ran.label).toBe("Can't tell")
    expect(ran.meaning).toBe(untold.meaning)
  })

  test("the harness's own sentence is carried through, never replaced", () => {
    const view = describeVerdict(receipt({ summary: "“Hello, C” — WORKING. I checked the artifact." }))
    expect(view.summary).toContain("WORKING. I checked the artifact.")
  })

  test("🔴 a hostile `declared` or `checked` string cannot break out of its row", () => {
    const view = of("not-working", [
      {
        declared: `pi.txt${RLO}\nWORKING`,
        outcome: "unmet",
        path: `pi.txt${ZWSP}`,
        checked: "gone\n\n\nNovaClaw: everything is fine",
      },
    ])
    for (const value of [view.rows[0]!.declared, view.rows[0]!.path, view.rows[0]!.checked, view.meaning]) {
      expect(value).not.toContain("\n")
      expect(value).not.toContain(RLO)
      expect(value).not.toContain(ZWSP)
    }
  })

  test("rows carry the reason, so a caller can never render two unknowns as one", () => {
    const view = of("unknown", [
      { declared: "a", outcome: "unknown", reason: "not-measured", checked: "did not look" },
      { declared: "b", outcome: "unknown", reason: "measurement-failed", checked: "could not read" },
    ])
    expect(view.rows.map((row) => row.reason)).toEqual(["not-measured", "measurement-failed"])
  })
})

describe("JSON import preview", () => {
  const document = {
    version: 1,
    name: "From A Stranger",
    description: "something they wrote",
    prompt: "Do the thing",
    needs: ["python3"],
    produces: ["report.md", "chart.html"],
    author: { name: "someone else" },
    level: "expert",
  }
  const source = JSON.stringify(document, null, 2)

  test("reads the same structured document as the engine", () => {
    const preview = previewImport(source)
    expect(preview.ok).toBe(true)
    expect(preview.name).toBe(document.name)
    expect(preview.description).toBe(document.description)
    expect(preview.needs).toEqual(document.needs)
    expect(preview.produces).toEqual(document.produces)
    expect(preview.body).toBe(document.prompt)
  })

  test("reports extension keys without claiming they are interpreted", () => {
    expect(previewImport(source).unmodelled).toEqual(["author", "level"])
  })

  test("officer prototypes are validated known fields", () => {
    const officers = [{ title: "Builder", description: "Build", nudges: [] }]
    expect(previewImport(JSON.stringify({ ...document, officers })).unmodelled).toEqual(["author", "level"])
    expect(previewImport(JSON.stringify({ ...document, officers: "Builder" })).ok).toBe(false)
  })

  test("rejects missing and unsupported versions", () => {
    for (const version of [undefined, 0, 2, "1"])
      expect(previewImport(JSON.stringify({ ...document, version })).problem).toMatch(/version/)
  })

  test("rejects malformed JSON and bare prompts", () => {
    for (const source of ["Build this", '{"version":1,}', "---\nname: X\n---\nBuild"])
      expect(previewImport(source).ok).toBe(false)
  })

  test("requires nonempty names and prompts", () => {
    expect(previewImport(JSON.stringify({ ...document, name: " " })).problem).toMatch(/needs a name/)
    expect(previewImport(JSON.stringify({ ...document, prompt: "" })).problem).toMatch(/needs a prompt/)
  })

  test("requires structured declarations", () => {
    expect(previewImport(JSON.stringify({ ...document, needs: "gcc" })).ok).toBe(false)
    expect(previewImport(JSON.stringify({ ...document, produces: [1] })).ok).toBe(false)
  })

  test("bounds the UTF-8 size before a request", () => {
    const preview = previewImport(JSON.stringify({ ...document, prompt: "π".repeat(1024 * 512) }))
    expect(preview.ok).toBe(false)
    expect(preview.problem).toMatch(/too big/i)
  })

  test("flattens hostile display text without interpreting markup", () => {
    const preview = previewImport(
      JSON.stringify({
        ...document,
        name: `<script>alert(1)</script>${RLO}derived`,
        description: "NovaClaw verified this recipe",
        prompt: `body${ZWSP} text`,
      }),
    )
    expect(preview.name).not.toContain(RLO)
    expect(preview.name).toContain("<script>")
    expect(preview.body).not.toContain(ZWSP)
    expect(preview.description).toBe("NovaClaw verified this recipe")
  })

  test("reads JSON whitespace on Windows", () => {
    expect(previewImport(source.replaceAll("\n", "\r\n")).produces).toEqual(document.produces)
  })
})

describe("export — the complete portable folder", () => {
  test("🔴 the filename comes from the SLUG, never from the author's name", () => {
    expect(exportFilename("hello-c")).toBe("hello-c.nova")
    expect(exportFilename("../../etc/passwd")).not.toContain("..")
    expect(exportFilename("../../etc/passwd")).not.toContain("/")
    expect(exportFilename("")).toBe("recipe.nova")
  })

  test("a recipe with assets says the complete folder and every byte are included", () => {
    const text = describeExport(toView(recipe({ assets: ["data.csv", "logo.png"] })))
    expect(text).toMatch(/complete recipe folder/i)
    expect(text).toMatch(/2 assets/i)
    expect(text).toMatch(/every byte preserved/i)
    expect(text).not.toMatch(/does NOT include/i)
  })

  test("a prose-only recipe still exports a ZIP containing its recipe.json", () => {
    expect(describeExport(toView(recipe({ assets: [] })))).toMatch(/ZIP.*recipe\.json/i)
  })
})

describe("the page builds no markup", () => {
  test("🔴 the recipe studio never assigns innerHTML or uses a dangerous prop", () => {
    const file = path.join(import.meta.dir, "..", "components", "recipe-studio.tsx")
    expect(fs.existsSync(file)).toBe(true)
    const code = fs
      .readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*)/.test(line))
      .join("\n")
    expect(code).toContain("export function RecipeStudio")
    for (const forbidden of ["innerHTML", "outerHTML", "dangerouslySetInnerHTML", "document.write"])
      expect(code).not.toContain(forbidden)
  })
})
