import { Show, createMemo } from "solid-js"
import type { JSX } from "solid-js"
import type { SessionChangeDiff, VcsFileDiff } from "@novaclaw/sdk/v2"
import { TabsV2 } from "@novaclaw/ui/v2/tabs-v2"
import { Icon } from "@novaclaw/ui/v2/icon"
import { ScrollView } from "@novaclaw/ui/scroll-view"
import { AppPage } from "@/components/app-page"
import { useFile } from "@/context/file"
import { useLanguage } from "@/context/language"
import { FileTabContent } from "./file-tabs"
import { SessionFilesSection } from "./session-files-section"
import { useSessionLayout } from "./session-layout"

type RenderDiff = (SessionChangeDiff & { file: string }) | VcsFileDiff

function renderDiff(value: SessionChangeDiff | VcsFileDiff): value is RenderDiff {
  return typeof value.file === "string"
}

export function SessionFilesScreen(props: {
  canReview: () => boolean
  diffs: () => (SessionChangeDiff | VcsFileDiff)[]
  diffsReady: () => boolean
  hasReview: () => boolean
  reviewCount: () => number
  reviewPanel: () => JSX.Element
  activeDiff?: string
  focusReviewDiff: (path: string) => void
}) {
  const file = useFile()
  const language = useLanguage()
  const { params, view } = useSessionLayout()
  const section = () => view().reviewPanel.section()
  const selectedFile = () => view().reviewPanel.selectedFile()
  const diffs = createMemo(() => props.diffs().filter(renderDiff))

  const openFile = (path: string) => {
    file.load(path)
    view().reviewPanel.openFile(path)
  }

  return (
    <Show when={!!params.id && view().reviewPanel.opened()}>
      <AppPage data-screen="session-files" class="flex size-full min-h-0 min-w-0 flex-col">
        <div
          data-slot="session-files-header"
          class="flex min-w-0 items-center gap-3 border-b border-v2-border-border-base px-3 py-2 sm:px-4"
        >
          <button
            type="button"
            data-action="session-files-back"
            class="-ml-1 flex size-7 shrink-0 items-center justify-center rounded-md text-v2-text-text-muted hover:bg-v2-background-bg-layer-02"
            aria-label={language.t("agentConfig.back")}
            title={language.t("agentConfig.back")}
            onClick={() => view().reviewPanel.close()}
          >
            <Icon name="chevron-left" size="normal" />
          </button>
          <span class="min-w-0 flex-1 truncate text-sm font-semibold">{language.t("context.files.title")}</span>
        </div>
        <TabsV2 value={section()} onChange={(value) => view().reviewPanel.setSection(value as "changes" | "all")} class="flex min-h-0 flex-1 flex-col">
          <TabsV2.List>
            <TabsV2.Trigger value="changes">
              {props.reviewCount()} {language.plural("session.review.change", props.reviewCount())}
            </TabsV2.Trigger>
            <TabsV2.Trigger value="all">{language.t("session.files.all")}</TabsV2.Trigger>
          </TabsV2.List>
          <TabsV2.Content value="changes" class="min-h-0 flex-1 overflow-clip">
            <div class="flex h-full min-h-0 flex-col md:flex-row">
              <ScrollView class="min-h-0 max-h-[35dvh] shrink-0 border-b border-v2-border-border-base md:max-h-none md:w-64 md:border-b-0 md:border-r">
                <SessionFilesSection
                  mode="changes"
                  diffs={diffs()}
                  diffsReady={props.diffsReady}
                  canReview={props.canReview}
                  hasReview={props.hasReview}
                  activeDiff={props.activeDiff}
                  focusDiff={props.focusReviewDiff}
                  openFile={openFile}
                />
              </ScrollView>
              <div class="min-h-0 min-w-0 flex-1">{props.reviewPanel()}</div>
            </div>
          </TabsV2.Content>
          <TabsV2.Content value="all" class="min-h-0 flex-1 overflow-clip">
            <div class="flex h-full min-h-0 flex-col md:flex-row">
              <ScrollView class="min-h-0 max-h-[35dvh] shrink-0 border-b border-v2-border-border-base md:max-h-none md:w-64 md:border-b-0 md:border-r">
                <SessionFilesSection
                  mode="all"
                  diffs={diffs()}
                  diffsReady={props.diffsReady}
                  canReview={props.canReview}
                  hasReview={props.hasReview}
                  activeDiff={props.activeDiff}
                  focusDiff={props.focusReviewDiff}
                  openFile={openFile}
                />
              </ScrollView>
              <div class="min-h-0 min-w-0 flex-1">
                <Show when={selectedFile()}>
                  {(path) => <FileTabContent tab={file.tab(path())} />}
                </Show>
              </div>
            </div>
          </TabsV2.Content>
        </TabsV2>
      </AppPage>
    </Show>
  )
}
