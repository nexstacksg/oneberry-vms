import { useI18n } from "../../../../i18n.js";
import { Button, Checkbox, Icon, SegmentedControl } from "../../../ui/index.js";
import { CameraSearch } from "./CameraSearch.jsx";

const ViewIcon = ({ path }) => (
  <svg className="mr-1.5 h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d={path} />
  </svg>
);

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
  addButton,
}) {
  const { t } = useI18n();
  return (
    <>
      <div className="pill-row flex flex-col gap-3 border-b border-border px-4 py-3 lg:flex-row lg:items-center lg:justify-between">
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
        <CameraSearch value={streamSearch} onChange={setStreamSearch} testId="streams-search" />
        <div className="flex flex-wrap items-center gap-2">
          {canModifyStreams && (
            <Button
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
          <SegmentedControl
            label="View"
            value={streamsViewMode}
            onChange={setStreamsViewMode}
            options={[
              { value: "table", label: <><ViewIcon path="M4 6h16M4 12h16M4 18h16" />Table</>, title: "Table view" },
              { value: "grid", label: <><ViewIcon path="M4 4h7v7H4V4Zm9 0h7v7h-7V4ZM4 13h7v7H4v-7Zm9 0h7v7h-7v-7Z" />Grid</>, title: "Grid view" },
            ]}
          />
          {addButton}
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
