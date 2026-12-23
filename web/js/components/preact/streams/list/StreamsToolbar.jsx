import { useI18n } from "../../../../i18n.js";
import { Button, Checkbox, Icon } from "../../../ui/index.js";

export function StreamsToolbar({
  canModifyStreams,
  selectionMode,
  selectedCount,
  isBulkWorking,
  handleBulkRecording,
  handleBulkEnable,
  handleBulkDisable,
  handleBulkDelete,
  toggleSelectAll,
  enterSelectionMode,
  exitSelectionMode,
  isSearchingStreams,
  visibleCount,
  totalCount,
  streamsViewMode,
  setStreamsViewMode,
  streamSearch,
  setStreamSearch,
}) {
  const { t } = useI18n();
  return (
    <>
      <div className="flex flex-col gap-3 border-b border-border px-4 py-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div
            className="text-sm font-semibold text-foreground"
            data-testid="streams-count"
          >
            {isSearchingStreams
              ? `${visibleCount} of ${totalCount} ${totalCount === 1 ? "stream" : "streams"}`
              : `${totalCount} ${totalCount === 1 ? "stream" : "streams"}`}
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            {streamsViewMode === "grid"
              ? "Card view for quick scanning"
              : "Table view for dense comparison"}
          </div>
        </div>
        {/* Search by name, IP address, RTSP link or tag (never by password) */}
        <div className="relative w-full lg:max-w-md lg:flex-1" role="search">
          <svg
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            aria-hidden="true"
          >
            <circle cx="7" cy="7" r="4.5" strokeWidth="1.5" />
            <path
              d="M10.5 10.5L14 14"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
          <input
            type="search"
            value={streamSearch}
            onInput={(e) => setStreamSearch(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setStreamSearch("");
              }
            }}
            placeholder="Search name, IP, RTSP link or tag"
            aria-label="Search cameras by name, IP address, RTSP link or tag"
            data-testid="streams-search"
            autoComplete="off"
            spellCheck={false}
            className="input streams-search-input w-full"
          />
          {streamSearch && (
            <button
              type="button"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="Clear search"
              title="Clear search"
              onClick={() => setStreamSearch("")}
            >
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeWidth="1.6"
                  d="M4.5 4.5l7 7M11.5 4.5l-7 7"
                />
              </svg>
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canModifyStreams && (
            <Button
              variant="ghost"
              size="sm"
              icon={<Icon name="select" />}
              pressed={selectionMode}
              title={t(
                selectionMode
                  ? "recordings.exitSelectionMode"
                  : "streams.enterSelectionMode",
              )}
              onClick={selectionMode ? exitSelectionMode : enterSelectionMode}
            >
              {t("streams.select")}
            </Button>
          )}
          <div className="inline-flex w-fit rounded-md border border-border bg-muted/30 p-1">
            <button
              type="button"
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-sm font-medium transition-colors ${
                streamsViewMode === "table"
                  ? "bg-card text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
              aria-pressed={streamsViewMode === "table"}
              onClick={() => setStreamsViewMode("table")}
              title="Table view"
            >
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M4 6h16M4 12h16M4 18h16"
                />
              </svg>
              Table
            </button>
            <button
              type="button"
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-sm font-medium transition-colors ${
                streamsViewMode === "grid"
                  ? "bg-card text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
              aria-pressed={streamsViewMode === "grid"}
              onClick={() => setStreamsViewMode("grid")}
              title="Grid view"
            >
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M4 4h7v7H4V4Zm9 0h7v7h-7V4ZM4 13h7v7H4v-7Zm9 0h7v7h-7v-7Z"
                />
              </svg>
              Grid
            </button>
          </div>
        </div>
      </div>
      {/* Bulk action toolbar — opens under the Select button, right above the list */}
      {canModifyStreams && selectionMode && (
        <div className="flex flex-wrap items-center gap-3 px-4 py-2 border-b border-border">
          <Checkbox
            label={t("streams.selectAll")}
            checked={visibleCount > 0 && selectedCount === visibleCount}
            indeterminate={selectedCount > 0 && selectedCount < visibleCount}
            disabled={isBulkWorking || visibleCount === 0}
            onChange={toggleSelectAll}
          />
          <span className="text-sm text-muted-foreground">
            {selectedCount > 0
              ? t("streams.selectedCount", { count: selectedCount })
              : t("streams.selectStreams")}
          </span>
          <button
            className="px-3 py-1 text-sm rounded border border-input bg-background hover:bg-accent transition-colors disabled:opacity-50"
            disabled={isBulkWorking || selectedCount === 0}
            onClick={handleBulkRecording}
          >
            {isBulkWorking ? t("streams.working") : t("bulkRecording.edit")}
          </button>
          <button
            className="px-3 py-1 text-sm rounded border transition-colors disabled:opacity-50"
            style={{
              borderColor: "hsl(var(--success))",
              color: "hsl(var(--success))",
              background: "transparent",
            }}
            onMouseOver={(e) =>
              (e.currentTarget.style.backgroundColor =
                "hsl(var(--success) / 0.1)")
            }
            onMouseOut={(e) =>
              (e.currentTarget.style.backgroundColor = "transparent")
            }
            disabled={isBulkWorking || selectedCount === 0}
            onClick={handleBulkEnable}
          >
            {isBulkWorking ? t("streams.working") : t("streams.enableSelected")}
          </button>
          <button
            className="px-3 py-1 text-sm rounded border border-input bg-background hover:bg-accent transition-colors disabled:opacity-50"
            disabled={isBulkWorking || selectedCount === 0}
            onClick={handleBulkDisable}
          >
            {isBulkWorking
              ? t("streams.working")
              : t("streams.disableSelected")}
          </button>
          <button
            className="px-3 py-1 text-sm rounded border transition-colors disabled:opacity-50"
            style={{
              borderColor: "hsl(var(--danger))",
              color: "hsl(var(--danger))",
              background: "transparent",
            }}
            onMouseOver={(e) =>
              (e.currentTarget.style.backgroundColor =
                "hsl(var(--danger) / 0.1)")
            }
            onMouseOut={(e) =>
              (e.currentTarget.style.backgroundColor = "transparent")
            }
            disabled={isBulkWorking || selectedCount === 0}
            onClick={handleBulkDelete}
          >
            {isBulkWorking ? t("streams.working") : t("streams.deleteSelected")}
          </button>
          <span className="ml-auto hidden text-xs text-muted-foreground lg:inline">
            {t("streams.selectRangeHint")}
          </span>
        </div>
      )}
    </>
  );
}
