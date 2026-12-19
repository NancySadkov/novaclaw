import { type Component, For, Show } from "solid-js"
import { useLanguage } from "@/context/language"

export type IssueLevel = "info" | "weak" | "strong"

export interface GenomeIssue {
  readonly level: IssueLevel
  readonly text: string
  readonly places?: readonly string[]
}

export const ISSUE_TONE: Record<IssueLevel, string> = {
  info: "text-v2-text-text-muted",
  weak: "text-v2-state-fg-warning",
  strong: "text-v2-state-fg-danger",
}

const RANK: Record<IssueLevel, number> = { info: 0, weak: 1, strong: 2 }

export const worstOf = (issues: readonly GenomeIssue[]): IssueLevel =>
  issues.reduce<IssueLevel>((worst, issue) => (RANK[issue.level] > RANK[worst] ? issue.level : worst), "info")

export const GenomeIssues: Component<{ readonly issues: readonly GenomeIssue[]; readonly slot: string }> = (props) => {
  const language = useLanguage()
  const serious = () => props.issues.filter((issue) => issue.level === "strong").length
  return (
    <Show when={props.issues.length > 0}>
      <details data-slot={props.slot} data-level={worstOf(props.issues)} class="flex flex-col gap-1">
        <summary class={`cursor-pointer select-none ${ISSUE_TONE[worstOf(props.issues)]}`}>
          {language.plural("settings.genome.issues", props.issues.length)}
          <Show when={serious() > 0}>{` · ${language.plural("settings.genome.issues.serious", serious())}`}</Show>
        </summary>
        <ol class="flex flex-col gap-1.5 pl-3 pt-1">
          <For each={props.issues}>
            {(issue) => (
              <li data-slot="genome-issue" data-level={issue.level} class="flex flex-col gap-0.5">
                <span class={ISSUE_TONE[issue.level]}>{issue.text}</span>
                <Show when={(issue.places?.length ?? 0) > 0}>
                  <ul class="flex flex-col gap-0.5 pl-3 text-v2-text-text-muted">
                    <For each={issue.places}>{(place) => <li data-slot="genome-issue-place">{place}</li>}</For>
                  </ul>
                </Show>
              </li>
            )}
          </For>
        </ol>
      </details>
    </Show>
  )
}
