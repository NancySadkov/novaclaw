import { type Component, createMemo, createSignal, Show } from "solid-js"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { Switch } from "@novaclaw/ui/v2/switch-v2"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { TextareaV2 } from "@novaclaw/ui/v2/textarea-v2"
import * as OperatorName from "@novaclaw/core/operator/name"
import { createSettledResource } from "@/utils/settled-resource"
import { showToast } from "@/utils/toast"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import { useServerSync } from "@/context/server-sync"
import { SettingsListV2 } from "./parts/list"
import { SettingsRowV2 } from "./parts/row"
import { SettingsExplainV2 } from "./explain"

interface OperatorState {
  readonly name: string
  readonly birthdate?: string
  readonly about?: string
  readonly shared: boolean
  readonly secretQuestion?: string
  readonly hasSecretAnswer: boolean
}

export const SettingsOperatorSection: Component = () => {
  const language = useLanguage()
  const global = useGlobal()
  const server = useServer()
  const serverSync = useServerSync()
  const ctx = createMemo(() => {
    const connection = server.current ?? global.servers.list()[0]
    return connection ? global.ensureServerCtx(connection) : undefined
  })
  const [operator, { mutate }] = createSettledResource(ctx, async (current) => {
    const response = await current.sdk.client.v2.operator.get()
    if (response.error !== undefined || response.data === undefined) throw new Error("operator unavailable")
    return response.data as OperatorState
  })
  const ownerName = () =>
    OperatorName.nameIn(ctx()?.agents.list() ?? [], () => operator()?.name ?? OperatorName.FALLBACK_NAME)
  const [question, setQuestion] = createSignal("")
  const [answer, setAnswer] = createSignal("")

  const failed = (error: unknown) =>
    showToast({
      variant: "error",
      title: language.t("settings.operator.toast.failed"),
      description: error instanceof Error ? error.message : String(error),
    })

  const answered = (response: { data?: unknown; error?: unknown }) => {
    if (response.error !== undefined) {
      const refusal = response.error as { message?: string }
      throw new Error(refusal.message ?? String(response.error))
    }
    mutate(response.data as OperatorState)
  }

  const saveFacts = (patch: { birthdate?: string | null; about?: string | null; shared?: boolean }) =>
    ctx()
      ?.sdk.client.v2.operator.set(patch)
      .then(answered)
      .catch(failed)

  const rename = (name: string) => {
    const chosen = name.trim()
    if (chosen === "" || chosen === ownerName()) return
    void serverSync()
      .updateConfig({ agents: { [OperatorName.OWNER_ID]: { name: chosen } } } as never)
      .catch(failed)
  }

  const saveSecret = () => {
    const asked = question().trim() || operator()?.secretQuestion || ""
    if (asked === "" || answer().trim() === "") return
    void ctx()
      ?.sdk.client.v2.operator.secret.set({ question: asked, answer: answer() })
      .then(answered)
      .then(() => {
        setQuestion("")
        setAnswer("")
        showToast({ variant: "success", title: language.t("settings.operator.secret.saved") })
      })
      .catch(failed)
  }

  const clearSecret = () =>
    void ctx()
      ?.sdk.client.v2.operator.secret.clear()
      .then(answered)
      .catch(failed)

  return (
    <div class="settings-v2-section">
      <div>
        <h3 class="settings-v2-section-title">{language.t("settings.operator.title")}</h3>
        <p class="settings-v2-field-description">{language.t("settings.operator.description")}</p>
      </div>

      <SettingsListV2>
        <SettingsRowV2
          title={language.t("settings.operator.name.title")}
          description={language.t("settings.operator.name.description")}
        >
          <div class="w-full sm:w-[220px]">
            <TextInputV2
              type="text"
              appearance="base"
              value={ownerName()}
              spellcheck={false}
              autocomplete="off"
              data-action="settings-operator-name"
              onChange={(event) => rename(event.currentTarget.value)}
              aria-label={language.t("settings.operator.name.title")}
            />
          </div>
        </SettingsRowV2>

        <SettingsRowV2
          title={language.t("settings.operator.birthdate.title")}
          description={language.t("settings.operator.birthdate.description")}
        >
          <div class="w-full sm:w-[220px]">
            <TextInputV2
              type="date"
              appearance="base"
              value={operator()?.birthdate ?? ""}
              data-action="settings-operator-birthdate"
              onChange={(event) => void saveFacts({ birthdate: event.currentTarget.value || null })}
              aria-label={language.t("settings.operator.birthdate.title")}
            />
          </div>
        </SettingsRowV2>

        <SettingsRowV2
          title={language.t("settings.operator.shared.title")}
          description={
            <>
              {language.t("settings.operator.shared.description")}
              <SettingsExplainV2 label={language.t("settings.operator.shared.title")}>
                {language.t("settings.operator.shared.description.more")}
              </SettingsExplainV2>
            </>
          }
        >
          <div data-action="settings-operator-shared">
            <Switch
              checked={operator()?.shared !== false}
              onChange={(checked) => void saveFacts({ shared: checked })}
              hideLabel
            >
              {language.t("settings.operator.shared.title")}
            </Switch>
          </div>
        </SettingsRowV2>
      </SettingsListV2>

      <p class="settings-v2-field-description">{language.t("settings.operator.about.description")}</p>
      <TextareaV2
        class="settings-v2-textarea"
        rows={5}
        value={operator()?.about ?? ""}
        placeholder={language.t("settings.operator.about.placeholder")}
        spellcheck={false}
        data-action="settings-operator-about"
        onChange={(event) => void saveFacts({ about: event.currentTarget.value.trim() || null })}
        aria-label={language.t("settings.operator.about.title")}
      />

      <SettingsListV2>
        <SettingsRowV2
          title={language.t("settings.operator.secret.title")}
          description={
            <>
              {operator()?.hasSecretAnswer
                ? language.t("settings.operator.secret.set", { question: operator()?.secretQuestion ?? "" })
                : language.t("settings.operator.secret.description")}
              <SettingsExplainV2 label={language.t("settings.operator.secret.title")}>
                {language.t("settings.operator.secret.description.more")}
              </SettingsExplainV2>
            </>
          }
        >
          <div class="flex w-full flex-col gap-2 sm:w-[260px]">
            <TextInputV2
              type="text"
              appearance="base"
              value={question()}
              placeholder={operator()?.secretQuestion ?? language.t("settings.operator.secret.question.placeholder")}
              autocomplete="off"
              data-action="settings-operator-secret-question"
              onInput={(event: InputEvent & { currentTarget: HTMLInputElement }) => setQuestion(event.currentTarget.value)}
              aria-label={language.t("settings.operator.secret.question")}
            />
            <TextInputV2
              type="password"
              appearance="base"
              value={answer()}
              placeholder={language.t("settings.operator.secret.answer.placeholder")}
              autocomplete="new-password"
              data-action="settings-operator-secret-answer"
              onInput={(event: InputEvent & { currentTarget: HTMLInputElement }) => setAnswer(event.currentTarget.value)}
              aria-label={language.t("settings.operator.secret.answer")}
            />
            <div class="flex gap-2">
              <ButtonV2
                data-action="settings-operator-secret-save"
                disabled={answer().trim() === "" || (question().trim() === "" && !operator()?.secretQuestion)}
                onClick={saveSecret}
              >
                {language.t("settings.operator.secret.save")}
              </ButtonV2>
              <Show when={operator()?.hasSecretAnswer}>
                <ButtonV2 data-action="settings-operator-secret-clear" onClick={clearSecret}>
                  {language.t("settings.operator.secret.clear")}
                </ButtonV2>
              </Show>
            </div>
          </div>
        </SettingsRowV2>
      </SettingsListV2>
    </div>
  )
}
