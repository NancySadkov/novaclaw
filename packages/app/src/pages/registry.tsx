import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { A } from "@solidjs/router"
import { createStore, type SetStoreFunction } from "solid-js/store"
import { useConfirm } from "@/components/dialog-confirm"
import { useGlobal } from "@/context/global"
import { useServer } from "@/context/server"
import { showToast } from "@/utils/toast"
import { failureDescription } from "@/utils/failure-copy"
import {
  registryDeleteRow,
  registryInsertRow,
  registryRows,
  registryTables,
  registryUpdateRow,
  type RegistryRow,
} from "@/utils/registry-api"
import { AppPage, AppPageHeader } from "@/components/app-page"
import { ExpertiseGate } from "@/components/expertise-gate"
import { RequiresLevel } from "@/context/expertise"
import { useLanguage } from "@/context/language"
import { resolveInstanceGlobalDirectory } from "@/utils/routing-directory"
import { answeredNothing, createSettledResource } from "@/utils/settled-resource"
import { createListState } from "@/utils/list-state"


const PAGE_SIZE = 100

const CONFIG_BACKED_TABLES = new Set(["runtime_setting"])
const NULL_LABEL = "∅ NULL"

function cellText(value: unknown): string {
  if (value === null || value === undefined) return NULL_LABEL
  return String(value)
}

export const REGISTRY_COPY = {
  tablesFailed: "Could not read the table list — the database did not answer.",
  tablesEmpty: "This database has no tables.",
  tablesLoading: "Reading tables…",
  rowsFailed: "Could not read these rows — the query did not answer.",
} as const

interface RegistryDraft {
  readonly table: string
  readonly columns: readonly string[]
  readonly draft: Record<string, string>
  readonly setDraft: SetStoreFunction<Record<string, string>>
}
type NewRowForm = RegistryDraft
type EditRowForm = RegistryDraft & { readonly row: RegistryRow }

function formDraft(values: Record<string, string>) {
  const [draft, setDraft] = createStore<Record<string, string>>(values)
  return { draft, setDraft }
}

export function RegistryPage() {
  const language = useLanguage()
  return (
    <RequiresLevel
      min="developer"
      fallback={
        <AppPage class="flex">
          <ExpertiseGate
            glyph="registry"
            title={language.t("registry.title")}
            description={language.t("registry.gate.description")}
          />
        </AppPage>
      }
    >
      <RegistryAppPage />
    </RequiresLevel>
  )
}

function RegistryAppPage() {
  const global = useGlobal()
  const server = useServer()
  const confirm = useConfirm()

  const conn = createMemo(() => server.current ?? global.servers.list()[0])
  const ctx = createMemo(() => {
    const c = conn()
    return c ? global.ensureServerCtx(c) : undefined
  })
  const [tick, setTick] = createSignal(0)

  const [routeDir, routeDirActions] = createSettledResource(ctx, resolveInstanceGlobalDirectory)

  const routingFailed = createMemo(() => routeDir.failed || answeredNothing(routeDir))

  const [selected, setSelected] = createSignal<string | undefined>()
  const [offset, setOffset] = createSignal(0)
  const [newForm, setNewForm] = createSignal<NewRowForm | undefined>()
  const [editForm, setEditForm] = createSignal<EditRowForm | undefined>()
  const newRowForm = createMemo(() => {
    const form = newForm()
    return form && form.table === selected() ? form : undefined
  })
  const editRowForm = createMemo(() => {
    const form = editForm()
    return form && form.table === selected() ? form : undefined
  })

  const [tables, tablesActions] = createSettledResource(
    () => {
      const cn = conn()
      const d = routeDir()
      return cn && d ? { cn, d, t: tick() } : undefined
    },
    ({ cn, d }) => registryTables(cn.http, { directory: d }),
  )
  const tableList = createListState(tables, { failedWhen: routingFailed })
  const tableRows = createMemo(() => {
    const state = tableList()
    return state.kind === "loaded" ? state.items : undefined
  })

  const [page, pageActions] = createSettledResource(
    () => {
      const cn = conn()
      const d = routeDir()
      const table = selected()
      return cn && d && table ? { cn, d, table, offset: offset(), t: tick() } : undefined
    },
    ({ cn, d, table, offset }) => registryRows(cn.http, { directory: d, table, limit: PAGE_SIZE, offset }),
  )
  const rowsFailed = createMemo(() => Boolean(selected()) && (page.failed || routingFailed()))

  function openTable(name: string) {
    setSelected(name)
    setOffset(0)
  }

  function openRow(row: RegistryRow) {
    const table = selected()
    if (!table) return
    const values: Record<string, string> = {}
    for (const [column, value] of Object.entries(row.values)) values[column] = cellText(value)
    setEditForm({ table, row, columns: Object.keys(row.values), ...formDraft(values) })
  }

  function openNewRow() {
    const table = selected()
    if (!table) return
    const columns = [...(page()?.columns ?? [])]
    const values: Record<string, string> = {}
    for (const column of columns) values[column] = ""
    setNewForm({ table, columns, ...formDraft(values) })
  }

  async function insertRow(form: NewRowForm) {
    const cn = conn()
    const d = routeDir()
    const table = form.table
    if (!cn || !d || !table) return
    if (CONFIG_BACKED_TABLES.has(table)) {
      const proceed = await confirm({
        title: `Insert into ${table}?`,
        description:
          `Rows in ${table} are live configuration. An unrecognised key makes the instance fail to start ` +
          `(it crash-loops until the row is removed by hand). Only insert a key you know the config schema accepts.`,
        confirmLabel: "Insert anyway",
        destructive: true,
      })
      if (!proceed) return
    }
    const values: Record<string, unknown> = {}
    for (const column of form.columns) {
      const value = form.draft[column]
      if (value !== undefined && value !== "") values[column] = value
    }
    try {
      await registryInsertRow(cn.http, { directory: d, table, values })
    } catch (error) {
      showToast({ variant: "error", title: "Insert failed", description: failureDescription(error) })
      return
    }
    setNewForm(undefined)
    setTick((t) => t + 1)
  }

  async function saveRow(form: EditRowForm) {
    const cn = conn()
    const d = routeDir()
    const table = form.table
    const row = form.row
    if (!cn || !d) return
    const values: Record<string, unknown> = {}
    for (const [column, original] of Object.entries(row.values)) {
      const edited = form.draft[column]
      if (edited === undefined || edited === cellText(original)) continue
      values[column] = edited
    }
    if (Object.keys(values).length === 0) {
      setEditForm(undefined)
      return
    }
    try {
      await registryUpdateRow(cn.http, { directory: d, table, rowid: row.rowid, values })
    } catch (error) {
      showToast({ variant: "error", title: "Registry write failed", description: failureDescription(error) })
      return
    }
    setEditForm(undefined)
    setTick((t) => t + 1)
  }

  async function deleteRow(form: EditRowForm) {
    const cn = conn()
    const d = routeDir()
    const table = form.table
    const row = form.row
    if (!cn || !d) return
    const proceed = await confirm({
      title: "Delete row",
      description: `Permanently delete rowid ${row.rowid} from ${table}? Foreign-key cascades apply.`,
      confirmLabel: "Delete",
    })
    if (!proceed) return
    try {
      await registryDeleteRow(cn.http, { directory: d, table, rowid: row.rowid })
    } catch (error) {
      showToast({ variant: "error", title: "Registry delete failed", description: failureDescription(error) })
      return
    }
    setEditForm(undefined)
    setTick((t) => t + 1)
  }

  const btn =
    "rounded-md px-2.5 py-1 text-xs font-medium text-v2-text-text-muted transition-colors hover:bg-v2-background-bg-layer-02 disabled:pointer-events-none disabled:opacity-40"

  return (
    <AppPage class="registry-app flex flex-col overflow-hidden">
      <AppPageHeader glyph="registry" title="Registry" hint="Instance database" />
      <A href="/debug" class="border-b border-v2-border-border-base px-4 py-2 text-xs text-v2-text-text-muted hover:text-v2-text-text-base">← Debug</A>
      <div class="registry-workspace flex min-h-0 flex-1">
        {/* 🔴 The rail used to be a bare `<For each={tables() ?? []}>` with no fallback of any kind,
            so a failed read rendered an empty 224px column: not an empty state, not an error,
            nothing — while the pane beside it invited the user to pick from the list that had just
            failed to arrive. Four states, four sentences (ruling 2). */}
        <nav class="registry-rail" aria-label="Database tables">
          <div class="registry-rail-heading">
            <span>TABLES</span>
            <Show when={tableRows()}>{(rows) => <span>{rows().length}</span>}</Show>
          </div>
          {/* `idle` and `loading` share the fallback's sentence. They are still separate facts, but
              a rail that has not asked yet and a rail that is asking both have nothing to list —
              what neither may do is render the empty state, or nothing at all. */}
          <Switch
            fallback={
              <div data-slot="registry-tables-loading" class="p-2 text-[12px] text-v2-text-text-faint">
                {REGISTRY_COPY.tablesLoading}
              </div>
            }
          >
            <Match when={tableList().kind === "failed"}>
              <div data-slot="registry-tables-failed" class="p-2 text-[12px] text-v2-state-fg-danger">
                {REGISTRY_COPY.tablesFailed}
                <button
                  type="button"
                  class={`${btn} mt-2 block`}
                  onClick={() => {
                    void routeDirActions.refetch()
                    void tablesActions.refetch()
                  }}
                >
                  Try again
                </button>
              </div>
            </Match>
            <Match when={tableList().kind === "empty"}>
              <div data-slot="registry-tables-empty" class="p-2 text-[12px] text-v2-text-text-faint">
                {REGISTRY_COPY.tablesEmpty}
              </div>
            </Match>
            <Match when={tableRows()}>
              {(rows) => (
                <For each={[...rows()]}>
                  {(table) => (
                    <button
                      type="button"
                      data-component="registry-table"
                      class="registry-table-choice flex items-center justify-between text-left transition-colors"
                      classList={{
                        "is-selected": selected() === table.name,
                      }}
                      aria-current={selected() === table.name ? "true" : undefined}
                      onClick={() => openTable(table.name)}
                    >
                      <span class="truncate font-mono">{table.name}</span>
                      <span class="shrink-0 pl-2 tabular-nums text-v2-text-text-faint">{table.rowCount}</span>
                    </button>
                  )}
                </For>
              )}
            </Match>
          </Switch>
        </nav>
        <div class="registry-detail min-w-0 flex-1 overflow-auto">
          <Switch
            fallback={
              <div class="p-6 text-[13px] text-v2-text-text-faint">
                {selected() ? "Loading…" : "Choose a table to inspect its rows."}
              </div>
            }
          >
            <Match when={rowsFailed()}>
              <div data-slot="registry-rows-failed" class="p-6 text-[13px] text-v2-state-fg-danger">
                {REGISTRY_COPY.rowsFailed}
                <button type="button" class={`${btn} mt-2 block`} onClick={() => void pageActions.refetch()}>
                  Try again
                </button>
              </div>
            </Match>
            {/* Nothing is selected AND the rail has no list to pick from: "pick a table" would be an
                instruction the screen cannot honour. */}
            <Match when={!selected() && tableList().kind === "failed"}>
              <div class="p-6 text-[13px] text-v2-text-text-faint">
                There is no table list to pick from — see the table navigator.
              </div>
            </Match>
            <Match when={page()}>
              {(current) => (
                <div class="registry-detail-content flex min-h-full flex-col">
                  <div class="registry-detail-heading">
                    <div class="min-w-0">
                      <span class="registry-kicker">DATABASE / TABLE</span>
                      <h2>{selected()}</h2>
                    </div>
                    <span class="registry-count">{current().rowCount} rows</span>
                  </div>
                  <div class="registry-table-scroll">
                    <table class="registry-data-table w-full border-collapse text-[12px]">
                      <thead>
                        <tr class="sticky top-0 bg-v2-background-bg-base text-left text-v2-text-text-faint">
                          <th class="border-b border-v2-border-border-base px-2 py-1.5 font-medium">rowid</th>
                          <For each={[...current().columns]}>
                            {(column) => (
                              <th class="border-b border-v2-border-border-base px-2 py-1.5 font-mono font-medium">
                                {column}
                              </th>
                            )}
                          </For>
                        </tr>
                      </thead>
                      <tbody>
                        <For each={[...current().rows]}>
                          {(row) => (
                            <tr
                              data-component="registry-row"
                              class="cursor-default transition-colors hover:bg-v2-background-bg-layer-01"
                              classList={{ "bg-v2-background-bg-layer-02": editRowForm()?.row.rowid === row.rowid }}
                              tabIndex={0}
                              aria-label={`Edit row ${row.rowid}`}
                              onClick={() => openRow(row)}
                              onKeyDown={(event) => {
                                if (event.key === "Enter" || event.key === " ") {
                                  event.preventDefault()
                                  openRow(row)
                                }
                              }}
                            >
                              <td class="border-b border-v2-border-border-muted px-2 py-1 tabular-nums text-v2-text-text-faint">
                                {row.rowid}
                              </td>
                              <For each={[...current().columns]}>
                                {(column) => (
                                  <td class="max-w-[280px] truncate border-b border-v2-border-border-muted px-2 py-1 font-mono text-v2-text-text-muted">
                                    {cellText(row.values[column])}
                                  </td>
                                )}
                              </For>
                            </tr>
                          )}
                        </For>
                      </tbody>
                    </table>
                  </div>
                  <div class="registry-pagination flex items-center gap-2 px-2 py-2 text-[12px] text-v2-text-text-faint">
                    <button
                      type="button"
                      class={btn}
                      disabled={offset() === 0}
                      onClick={() => setOffset(Math.max(0, offset() - PAGE_SIZE))}
                    >
                      ← Prev
                    </button>
                    <span class="tabular-nums">
                      {current().rowCount === 0 ? 0 : offset() + 1}–{Math.min(offset() + PAGE_SIZE, current().rowCount)}{" "}
                      of {current().rowCount}
                    </span>
                    <button
                      type="button"
                      class={btn}
                      disabled={offset() + PAGE_SIZE >= current().rowCount}
                      onClick={() => setOffset(offset() + PAGE_SIZE)}
                    >
                      Next →
                    </button>
                    <button type="button" class={btn} onClick={openNewRow} disabled={!selected()}>
                      Add row
                    </button>
                  </div>
                  <Show when={newRowForm()}>
                    {(form) => (
                      <div
                        data-component="registry-new-row"
                        class="registry-editor border-t border-v2-border-border-base p-3"
                      >
                        <div class="mb-2 flex items-center gap-2">
                          <span class="text-[12px] font-semibold text-v2-text-text-base">
                            New row in {form().table}
                          </span>
                          <Show when={CONFIG_BACKED_TABLES.has(form().table)}>
                            <span class="text-[11px] text-v2-state-fg-warning">
                              live config — an unknown key stops the instance booting
                            </span>
                          </Show>
                          <div class="flex-1" />
                          <button type="button" class={btn} onClick={() => void insertRow(form())}>
                            Insert
                          </button>
                          <button type="button" class={btn} onClick={() => setNewForm(undefined)}>
                            Cancel
                          </button>
                        </div>
                        <div class="registry-editor-fields grid gap-2">
                          <For each={[...form().columns]}>
                            {(column) => (
                              <>
                                <div class="pt-1 font-mono text-[12px] text-v2-text-text-faint">{column}</div>
                                <textarea
                                  rows={1}
                                  aria-label={column}
                                  data-registry-new-column={column}
                                  class="min-h-7 w-full resize-y rounded-[6px] border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1 font-mono text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                                  value={form().draft[column] ?? ""}
                                  onInput={(event) => form().setDraft(column, event.currentTarget.value)}
                                />
                              </>
                            )}
                          </For>
                        </div>
                        <div class="pt-2 text-[11px] text-v2-text-text-faint">
                          Blank fields are left unset, so the column default (or NULL) applies.
                        </div>
                      </div>
                    )}
                  </Show>
                  <Show when={editRowForm()}>
                    {(form) => (
                      <div
                        data-component="registry-editor"
                        class="registry-editor border-t border-v2-border-border-base p-3"
                      >
                        <div class="mb-2 flex items-center gap-2">
                          <span class="text-[12px] font-semibold text-v2-text-text-base">
                            Edit rowid {form().row.rowid}
                          </span>
                          <div class="flex-1" />
                          <button type="button" class={btn} onClick={() => void saveRow(form())}>
                            Save changes
                          </button>
                          <button type="button" class={btn} onClick={() => void deleteRow(form())}>
                            Delete row
                          </button>
                          <button type="button" class={btn} onClick={() => setEditForm(undefined)}>
                            Close
                          </button>
                        </div>
                        <div class="registry-editor-fields grid gap-2">
                          <For each={[...form().columns]}>
                            {(column) => (
                              <>
                                <div class="pt-1 font-mono text-[12px] text-v2-text-text-faint">{column}</div>
                                <textarea
                                  rows={1}
                                  aria-label={column}
                                  data-registry-column={column}
                                  class="min-h-7 w-full resize-y rounded-[6px] border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1 font-mono text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                                  value={form().draft[column] ?? ""}
                                  onInput={(event) => form().setDraft(column, event.currentTarget.value)}
                                />
                              </>
                            )}
                          </For>
                        </div>
                        <div class="pt-2 text-[11px] text-v2-text-text-faint">
                          Only changed fields are written. A field left as “{NULL_LABEL}” stays untouched.
                        </div>
                      </div>
                    )}
                  </Show>
                </div>
              )}
            </Match>
          </Switch>
        </div>
      </div>
    </AppPage>
  )
}
