/**
 * LightNVR Web Interface StreamsView Component
 * React component for the streams page
 */

import { StreamsToolbar } from './list/StreamsToolbar.jsx';
import { StreamsTable } from './list/StreamsTable.jsx';
import { StreamCard } from './list/StreamCard.jsx';
import { useState, useEffect, useMemo } from 'preact/hooks';
import { showStatusMessage } from '../ToastContainer.jsx';
import { ContentLoader } from '../LoadingIndicator.jsx';
import { ConfirmDialog, Tabs } from '../../ui/index.js';
import { StreamDeleteModal } from './StreamDeleteModal.jsx';
import { StreamBulkActionModal } from './StreamBulkActionModal.jsx';
import { StreamConfigModal } from './config/StreamConfigModal.jsx';
import { AddCameraDialog } from './add/AddCameraDialog.jsx';
import { HealthView } from './health/HealthView.jsx';
import { useSessionRole } from '../../../hooks/use-session-role.js';
import { useQuery } from '../../../query-client.js';
import { useStreamStatuses } from './hooks/useStreamStatuses.js';
import { useStreamForm } from './config/useStreamForm.js';
import { useStreamMutations } from './hooks/useStreamMutations.js';
import { useStreamSelection } from './hooks/useStreamSelection.js';
import { useStableHandlers } from './hooks/useStableHandlers.js';
import { useI18n } from '../../../i18n.js';
import { useSortableData } from '../useSortableData.js';
import { matchCameraSearch, parseCameraSearch } from '../../../utils/camera-search-utils.js';

const streamSortValues = {
  name: (stream) => (stream.name || '').toLowerCase(),
  status: (stream) => (stream.status || '').toLowerCase(),
  url: (stream) => (stream.url || '').toLowerCase(),
  resolution: (stream) => (stream.width || 0) * (stream.height || 0),
  fps: (stream) => stream.fps || 0,
  recording: (stream) => stream.record ? 1 : 0,
};

const DISCOVERY_CAMERA_HANDOFF_KEY = 'oneberry.discoveryCameraHandoff';

/**
 * StreamsView component
 * @returns {JSX.Element} StreamsView component
 */
export function StreamsView() {
  const { t } = useI18n();

  const { userRole, roleLoading, isDemoMode } = useSessionRole();
  // Check if user can modify streams (admin or user role, not viewer)
  // While loading, default to enabled so admin/user doesn't see hidden buttons
  const canModifyStreams = roleLoading || userRole === 'admin' || userRole === 'user';
  // Stream creation is restricted to administrators.
  const canCreateStreams = roleLoading || userRole === 'admin';
  // Check if credentials should be hidden (demo mode or viewer role)
  const shouldHideCredentials = isDemoMode || userRole === 'viewer';

  // State for streams data
  const [activeTab, setActiveTab] = useState('streams');
  const [streamsViewMode, setStreamsViewMode] = useState(() => {
    if (typeof window === 'undefined') return 'table';
    return localStorage.getItem('oneberry.streamsViewMode') === 'grid' ? 'grid' : 'table';
  });
  // Add Camera dialog: null = closed, else {view, host, folderId} to open it with
  const [addCameraRequest, setAddCameraRequest] = useState(null);

  // Track which stream rows are expanded to show health/status details
  const [expandedStreams, setExpandedStreams] = useState({});

  const toggleStreamExpand = (streamName) => {
    setExpandedStreams(prev => ({
      ...prev,
      [streamName]: !prev[streamName]
    }));
  };

  useEffect(() => {
    try {
      localStorage.setItem('oneberry.streamsViewMode', streamsViewMode);
    } catch {
      // Ignore storage failures in private or locked-down browser contexts.
    }
  }, [streamsViewMode]);

  // Track which stream URL credentials are currently revealed (by stream name).
  // By default every URL with credentials is masked, even for admins.
  const [revealedUrls, setRevealedUrls] = useState(new Set());

  const toggleUrlReveal = (streamName, e) => {
    e.stopPropagation();
    setRevealedUrls(prev => {
      const next = new Set(prev);
      next.has(streamName) ? next.delete(streamName) : next.add(streamName);
      return next;
    });
  };

  // Camera search (name, IP address, RTSP link, tags)
  const [streamSearch, setStreamSearch] = useState('');

  // Fetch streams data
  const {
    data: streamsResponse = [],
    dataUpdatedAt,
    isLoading
  } = useQuery(['streams'], '/api/streams', {
    timeout: 10000,
    retries: 2,
    retryDelay: 1000
  }, { refetchOnMount: 'always' });

  const {
    data: locationCatalog = { buildings: [] }
  } = useQuery(['locations'], '/api/locations', {
    timeout: 10000,
    retries: 1,
    retryDelay: 1000
  });

  // Fetch detection models
  const {
    data: detectionModelsData
  } = useQuery(['detectionModels'], '/api/detection/models', {
    timeout: 5000,
    retries: 1,
    retryDelay: 1000
  });

  // Sidebar camera folders (same cache key as the sidebar, so both stay in sync)
  const { data: cameraFoldersData } = useQuery(['camera-folders'], '/api/camera-folders', {
    timeout: 10000,
    retries: 1,
    retryDelay: 1000
  });
  const cameraFolders = Array.isArray(cameraFoldersData?.folders) ? cameraFoldersData.folders : [];

  // Per-camera display settings (forced picture shape), shared with Live View
  const { data: cameraDisplayData } = useQuery(['camera-display'], '/api/camera-display', {
    timeout: 10000,
    retries: 1,
    retryDelay: 1000
  });

  // Process the response to handle both array and object formats
  const inventory = Array.isArray(streamsResponse) ? streamsResponse : (streamsResponse.streams || []);
  const streams = useStreamStatuses(inventory, dataUpdatedAt, activeTab === 'streams');

  const { sortedItems: sortedStreams, sortColumn, sortDirection, handleSort } =
    useSortableData(streams, null, streamSortValues);
  const streamSearchTerms = useMemo(() => parseCameraSearch(streamSearch), [streamSearch]);
  const isSearchingStreams = streamSearchTerms.length > 0;
  const visibleStreams = useMemo(() => (
    streamSearchTerms.length
      ? sortedStreams.filter(stream => matchCameraSearch(stream, streamSearchTerms))
      : sortedStreams
  ), [sortedStreams, streamSearchTerms]);

  // State for delete modal
  const [deleteModalVisible, setDeleteModalVisible] = useState(false);
  const [streamToDelete, setStreamToDelete] = useState(null);

  // Compute hasData from streams
  const hasData = streams && streams.length > 0;

  // Extract detection models from query result
  const detectionModels = detectionModelsData?.models || [];

  // Open delete modal
  const openDeleteModal = (stream) => {
    setStreamToDelete(stream);
    setDeleteModalVisible(true);
  };

  // Close delete modal
  const closeDeleteModal = () => {
    setDeleteModalVisible(false);
    setStreamToDelete(null);
  };

  const {
    saveStream, handleCamerasAdded, handleToggleStreamEnabled,
    disableStream, deleteStream, isDeleting, isDisabling,
    streamToDisable, confirmDisableStream, cancelDisableStream,
    isSaving, enablingStream
  } = useStreamMutations({ canCreateStreams, cameraFolders, closeDeleteModal });

  const { modalVisible, modalProps, openEditStreamModal, openCloneStreamModal } =
    useStreamForm({ canCreateStreams, cameraDisplayData, saveStream });

  const {
    selectionMode, enterSelectionMode, exitSelectionMode, selectedStreams,
    selectStream, toggleSelectAll, isBulkWorking, bulkActionModal,
    requestAction, confirmAction, cancelAction
  } = useStreamSelection({ visibleStreams, isSearchingStreams });

  // Open the Add Camera dialog (optionally at a camera's address or with a
  // folder chosen, for links from the sidebar)
  const openAddCameraDialog = ({ view = 'discover', host = '', folderId = '' } = {}) => {
    if (!canCreateStreams) {
      showStatusMessage(t('streams.createStreamForbidden'), 'error', 5000);
      return;
    }
    setAddCameraRequest({ view, host, folderId });
  };

  useEffect(() => {
    if (typeof window === 'undefined' || !canCreateStreams) {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    if (params.get('discover') !== '1') {
      return;
    }

    let handoffDevice = null;
    try {
      const rawHandoff = sessionStorage.getItem(DISCOVERY_CAMERA_HANDOFF_KEY);
      if (rawHandoff) {
        const parsed = JSON.parse(rawHandoff);
        if (parsed?.device?.ip_address) {
          handoffDevice = parsed.device;
        }
      }
      sessionStorage.removeItem(DISCOVERY_CAMERA_HANDOFF_KEY);
    } catch (error) {
      // Ignore malformed or unavailable session storage.
    }

    // A camera found by background discovery (sidebar "Found cameras"):
    // open Add Camera at its address
    const cameraIp = params.get('camera') || handoffDevice?.ip_address || '';
    openAddCameraDialog(cameraIp ? { view: 'manual', host: cameraIp } : {});

    params.delete('discover');
    params.delete('camera');
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`;
    window.history.replaceState({}, '', nextUrl);
  }, [canCreateStreams]);

  // Edit / Delete requested from the sidebar camera menu via
  // streams.html?edit=<name> or ?delete=<name>. The SPA keeps this view
  // mounted when navigating within it, so also re-check on oneberry:navigate.
  const [sidebarActionTick, setSidebarActionTick] = useState(0);
  useEffect(() => {
    const onNavigate = () => setSidebarActionTick(tick => tick + 1);
    window.addEventListener('oneberry:navigate', onNavigate);
    return () => window.removeEventListener('oneberry:navigate', onNavigate);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || roleLoading || isLoading) {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const editName = params.get('edit');
    const deleteName = params.get('delete');
    const addToFolder = params.get('add') === '1' ? (params.get('folder') || '') : null;
    if (!editName && !deleteName && addToFolder === null) {
      return;
    }

    params.delete('edit');
    params.delete('delete');
    params.delete('add');
    params.delete('folder');
    const nextSearch = params.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`);

    if (addToFolder !== null) {
      openAddCameraDialog({ folderId: addToFolder });
      return;
    }

    if (!canModifyStreams) {
      showStatusMessage('You do not have permission to edit or delete cameras.', 'error', 5000);
      return;
    }

    const targetName = editName || deleteName;
    const stream = streams.find(s => s.name === targetName);
    if (!stream) {
      showStatusMessage(`Camera "${targetName}" was not found`, 'error', 5000);
      return;
    }

    if (editName) {
      openEditStreamModal(stream.name);
    } else {
      openDeleteModal(stream);
    }
  }, [roleLoading, isLoading, canModifyStreams, canCreateStreams, streamsResponse, sidebarActionTick]);

  const getStreamStatusMeta = (stream) => {
    const statusColor =
      stream.status === 'Degraded'     ? 'hsl(var(--warning, 45 93% 47%))' :
      stream.status === 'Running'      ? 'hsl(var(--success))' :
      stream.status === 'Starting'     ? 'hsl(var(--warning, 45 93% 47%))' :
      stream.status === 'Reconnecting' ? 'hsl(var(--warning, 45 93% 47%))' :
      stream.status === 'Error'        ? 'hsl(var(--danger))' :
      stream.status === 'Stopping'     ? 'hsl(var(--warning, 45 93% 47%))' :
      stream.status === 'Stopped'      ? 'hsl(var(--danger))' :
      'hsl(var(--muted-foreground))';
    const statusLabel =
      stream.status === 'Degraded'     ? t('streamHealth.degraded') :
      stream.status === 'Running'      ? t('streams.running')      :
      stream.status === 'Starting'     ? t('streams.starting')     :
      stream.status === 'Reconnecting' ? t('streams.reconnecting') :
      stream.status === 'Error'        ? t('streams.error')        :
      stream.status === 'Stopping'     ? t('streams.stopping')     :
      stream.status === 'Stopped'      ? t('streams.stopped')      :
      (stream.status || t('common.unknown'));

    return { statusColor, statusLabel };
  };

  // Rows and cards are memoised: give them handlers that keep their identity
  // and only the per-camera flags they show, so a refresh skips unchanged ones
  const handlers = useStableHandlers({
    selectStream,
    toggleStreamExpand,
    toggleUrlReveal,
    getStreamStatusMeta,
    openEditStreamModal,
    openCloneStreamModal,
    handleToggleStreamEnabled,
    openDeleteModal
  });
  const listMode = canModifyStreams && selectionMode;
  const rowProps = (stream) => ({
    stream,
    selectionMode: listMode,
    isSelected: selectedStreams.has(stream.name),
    isExpanded: !!expandedStreams[stream.name],
    isRevealed: !shouldHideCredentials && revealedUrls.has(stream.name),
    isEnabling: enablingStream === stream.name,
    canModifyStreams,
    canCreateStreams,
    shouldHideCredentials,
    handlers
  });

  return (
    <section id="streams-page" className="page">
      <div className="ui-card page-header flex justify-between items-center mb-4 p-4">
        <h2 className="text-xl font-bold">{t('nav.streams')}</h2>
        <div className="controls flex items-center space-x-2">
          {!canModifyStreams && userRole && (
            <span className="text-sm text-muted-foreground italic mr-2">
              {t('streams.readOnlyInsufficientPermissions')}
            </span>
          )}
          {canModifyStreams && !canCreateStreams && userRole === 'user' && (
            <span className="text-sm text-muted-foreground italic mr-2">
              {t('streams.createStreamRestricted')}
            </span>
          )}
          {canModifyStreams && canCreateStreams && (
            <button
              id="add-stream-btn"
              className="btn btn-primary focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2"
              onClick={() => openAddCameraDialog()}
              title="Find cameras on the network, or add one by address"
            >
              Add Camera
            </button>
          )}
        </div>
      </div>
      <Tabs
        variant="page"
        class="mb-4"
        label={t('nav.streams')}
        value={activeTab}
        onChange={setActiveTab}
        items={[
          { value: 'streams', label: t('nav.streams'), id: 'streams-tab', controls: 'streams-panel' },
          { value: 'health', label: t('nav.health'), id: 'health-tab', controls: 'health-panel' },
        ]}
      />

      {activeTab === 'health' ? (
        <div role="tabpanel" id="health-panel" aria-labelledby="health-tab">
          <HealthView />
        </div>
      ) : (
        <div role="tabpanel" id="streams-panel" aria-labelledby="streams-tab">
          <ContentLoader
            isLoading={isLoading}
            hasData={hasData}
            loadingMessage={t('streams.loadingStreams')}
            emptyMessage={canModifyStreams ? t('streams.noStreamsConfiguredYetAdd') : t('streams.noStreamsConfiguredYet')}
          >
            <div className="ui-card streams-container overflow-hidden">
              <StreamsToolbar
                canModifyStreams={canModifyStreams}
                selectionMode={selectionMode}
                selectedCount={selectedStreams.size}
                isBulkWorking={isBulkWorking}
                handleBulkEnable={() => requestAction('enable')}
                handleBulkDisable={() => requestAction('disable')}
                handleBulkDelete={() => requestAction('delete')}
                toggleSelectAll={toggleSelectAll}
                enterSelectionMode={enterSelectionMode}
                exitSelectionMode={exitSelectionMode}
                isSearchingStreams={isSearchingStreams}
                visibleCount={visibleStreams.length}
                totalCount={sortedStreams.length}
                streamsViewMode={streamsViewMode}
                setStreamsViewMode={setStreamsViewMode}
                streamSearch={streamSearch}
                setStreamSearch={setStreamSearch}
              />
              {streamsViewMode === 'table' ? (
                <StreamsTable
                  visibleStreams={visibleStreams}
                  isSearchingStreams={isSearchingStreams}
                  streamSearch={streamSearch}
                  setStreamSearch={setStreamSearch}
                  toggleSelectAll={toggleSelectAll}
                  handleSort={handleSort}
                  sortColumn={sortColumn}
                  sortDirection={sortDirection}
                  selectionMode={listMode}
                  selectedCount={selectedStreams.size}
                  rowProps={rowProps}
                />
              ) : (
                <div id="streams-grid" className="grid gap-4 p-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                  {isSearchingStreams && visibleStreams.length === 0 && (
                    <div className="col-span-full text-sm text-muted-foreground" style={{ padding: '2.5rem 1rem', textAlign: 'center' }} data-testid="streams-search-empty">
                      No cameras match "{streamSearch.trim()}".{' '}
                      <button type="button" className="font-medium text-primary hover:underline" onClick={() => setStreamSearch('')}>Clear search</button>
                    </div>
                  )}
                  {visibleStreams.map(stream => (
                    <StreamCard key={stream.name} {...rowProps(stream)} />
                  ))}
                </div>
              )}
            </div>
          </ContentLoader>
        </div>
      )}

      {deleteModalVisible && streamToDelete && (
        <StreamDeleteModal
            streamId={streamToDelete.name}
            streamName={streamToDelete.name}
            onClose={closeDeleteModal}
            onDisable={disableStream}
            onDelete={deleteStream}
            isDeleting={isDeleting}
            isDisabling={isDisabling}
        />
      )}

      {streamToDisable && (
        <ConfirmDialog
          title={t('streams.confirmDisable')}
          tone="warning"
          busy={isDisabling}
          confirmLabel={t('streams.toggleDisable')}
          cancelLabel={t('common.cancel')}
          onConfirm={confirmDisableStream}
          onClose={cancelDisableStream}
        >
          <p class="font-medium text-foreground">{streamToDisable}</p>
          <p>{t('live.disableStreamConfirm')}</p>
        </ConfirmDialog>
      )}

      {bulkActionModal && (
        <StreamBulkActionModal
            action={bulkActionModal}
            streamNames={[...selectedStreams]}
            onClose={cancelAction}
            onConfirm={confirmAction}
            isWorking={isBulkWorking}
        />
      )}

      {modalVisible && (
        <StreamConfigModal
          {...modalProps}
          isSaving={isSaving}
          detectionModels={detectionModels}
          cameraFolders={cameraFolders}
          hideCredentials={shouldHideCredentials}
          streams={streams}
          locationCatalog={locationCatalog}
        />
      )}

      <AddCameraDialog
        isOpen={addCameraRequest !== null}
        initialView={addCameraRequest?.view}
        initialHost={addCameraRequest?.host}
        initialFolderId={addCameraRequest?.folderId}
        onClose={() => setAddCameraRequest(null)}
        existingNames={streams.map(stream => stream.name)}
        folders={cameraFolders}
        onCamerasAdded={handleCamerasAdded}
        onEditCamera={(name) => { setAddCameraRequest(null); openEditStreamModal(name); }}
      />
    </section>
  );
}
