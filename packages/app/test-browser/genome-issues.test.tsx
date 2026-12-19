import { testPlatform } from "./lib/test-platform"
import { expect, test } from "bun:test"
import { render } from "solid-js/web"
import type { ParentProps } from "solid-js"
import { PlatformProvider } from "@/context/platform"
import { LanguageProvider } from "@/context/language"
import { GenomeIssues } from "@/components/settings-v2/genome-issues"

function Providers(props: ParentProps) {
  return (
    <PlatformProvider value={testPlatform({ openLink() {}, back() {}, forward() {}, restart: async () => {}, notify: async () => {} })}>
      <LanguageProvider locale="en">{props.children}</LanguageProvider>
    </PlatformProvider>
  )
}

const mount = (issues: Parameters<typeof GenomeIssues>[0]["issues"]) => {
  const host = document.createElement("div")
  document.body.append(host)
  const dispose = render(() => <Providers><GenomeIssues issues={issues} slot="genome-issues-under-test" /></Providers>, host)
  return { host, dispose: () => { dispose(); host.remove() } }
}

test("the genome's issues fold under one line, and opening it shows each issue with the conversations it is in", () => {
  const { host, dispose } = mount([
    { level: "info", text: "No conversation calls a tool." },
    {
      level: "strong",
      text: "3 conversations are longer than about 8192 tokens.",
      places: ['genomics.json conversation 4: "genma-export.json in your folder…" (about 12862 tokens), linked 3 times'],
    },
  ])
  try {
    const fold = host.querySelector<HTMLDetailsElement>('[data-slot="genome-issues-under-test"]')!
    expect(fold.open).toBe(false)
    expect(fold.dataset.level).toBe("strong")
    expect(fold.querySelector("summary")!.textContent).toBe("2 issues · 1 serious")
    const issues = [...fold.querySelectorAll('[data-slot="genome-issue"]')]
    expect(issues.map((issue) => (issue as HTMLElement).dataset.level)).toEqual(["info", "strong"])
    const places = [...fold.querySelectorAll('[data-slot="genome-issue-place"]')].map((place) => place.textContent)
    expect(places).toEqual(['genomics.json conversation 4: "genma-export.json in your folder…" (about 12862 tokens), linked 3 times'])
  } finally {
    dispose()
  }
})

test("NEGATIVE CONTROL: a genome with no issues shows no fold at all", () => {
  const { host, dispose } = mount([])
  try {
    expect(host.querySelector('[data-slot="genome-issues-under-test"]')).toBeNull()
  } finally {
    dispose()
  }
})
