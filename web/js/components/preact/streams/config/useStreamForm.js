import { useRef, useState } from 'preact/hooks';
import { fetchJSON, useQueryClient } from '../../../../query-client.js';
import { useI18n } from '../../../../i18n.js';
import { showStatusMessage } from '../../ToastContainer.jsx';
import { detectedInfoToFormFields, formatDetectedSummary, isProbeableStreamUrl } from '../../../../utils/stream-probe-utils.js';

function buildStreamFormState(stream, motion, {
  name = stream.name || '',
  resetVideo = false,
  detectionZones = stream.detection_zones || [],
} = {}) {
  return {
    ...stream,
    name,
    // The saved name, so an edit can tell whether the camera is being renamed
    originalName: stream.name || '',
    width: resetVideo ? 0 : (stream.width || 0),
    height: resetVideo ? 0 : (stream.height || 0),
    fps: resetVideo ? 0 : (stream.fps || 0),
    codec: stream.codec || 'h264',
    protocol: (stream.protocol != null ? stream.protocol : 0).toString(),
    priority: (stream.priority != null ? stream.priority : 5).toString(),
    segment: stream.segment_duration || 60,
    detectionThreshold: stream.detection_threshold || 50,
    detectionInterval: stream.detection_interval || 10,
    preBuffer: stream.pre_detection_buffer || 10,
    detectionZones,
    postBuffer: stream.post_detection_buffer || 30,
    secondaryUrl: stream.secondary_url || '',
    adminUrl: stream.admin_url || '',
    streamingEnabled: stream.streaming_enabled !== undefined ? stream.streaming_enabled : true,
    isOnvif: stream.isOnvif !== undefined ? stream.isOnvif : false,
    onvifUsername: stream.onvif_username || '',
    onvifPassword: stream.onvif_password || '',
    onvifProfile: stream.onvif_profile || '',
    onvifPort: stream.onvif_port || 0,
    detectionEnabled: stream.detection_based_recording || false,
    detectionModel: stream.detection_model || '',
    recordAudio: stream.record_audio !== undefined ? stream.record_audio : true,
    // Which stream is recorded: main (high) or sub (low). Live View picks its own per tile.
    recordingQuality: stream.recording_quality === 'low' ? 'low' : 'high',
    backchannelEnabled: stream.backchannel_enabled !== undefined ? stream.backchannel_enabled : false,
    motionRecordingEnabled: motion ? !!motion.enabled : false,
    motionPreBuffer: motion ? (motion.pre_buffer_seconds || 5) : 5,
    motionPostBuffer: motion ? (motion.post_buffer_seconds || 10) : 10,
    motionMaxDuration: motion ? (motion.max_file_duration || 300) : 300,
    motionRetentionDays: motion ? (motion.retention_days || 7) : 7,
    motionCodec: motion ? (motion.codec || 'h264') : 'h264',
    motionQuality: motion ? (motion.quality || 'medium') : 'medium',
    ptzEnabled: stream.ptz_enabled !== undefined ? stream.ptz_enabled : false,
    ptzMaxX: stream.ptz_max_x || 0,
    ptzMaxY: stream.ptz_max_y || 0,
    ptzMaxZ: stream.ptz_max_z || 0,
    ptzHasHome: stream.ptz_has_home !== undefined ? stream.ptz_has_home : false,
    detectionObjectFilter: stream.detection_object_filter || 'none',
    detectionObjectFilterList: stream.detection_object_filter_list || '',
    retentionDays: stream.retention_days || 0,
    detectionRetentionDays: stream.detection_retention_days || 0,
    maxStorageMb: stream.max_storage_mb || 0,
    recordOnSchedule: stream.record_on_schedule || false,
    recordingSchedule: (Array.isArray(stream.recording_schedule) && stream.recording_schedule.length === 168)
      ? stream.recording_schedule
      : Array(168).fill(true),
    tags: stream.tags || '',
    motionTriggerSource: stream.motion_trigger_source || ''
  };
}

const normalizeRecordingSchedule = (recordingSchedule, recordOnSchedule) => {
  if (!recordOnSchedule) {
    return Array(168).fill(true);
  }
  if (Array.isArray(recordingSchedule) && recordingSchedule.length === 168) {
    return recordingSchedule;
  }
  return Array(168).fill(true);
};

// What identifies one test: the URL plus anything that changes how it connects.
// A result is only shown while these still match, so editing the URL clears it.
const getStreamProbeKey = (stream) => JSON.stringify([
  (stream?.url || '').trim(),
  String(stream?.protocol),
  stream?.isOnvif ? stream.onvifUsername || '' : '',
  stream?.isOnvif ? stream.onvifPassword || '' : '',
]);

export function useStreamForm({ canCreateStreams, cameraDisplayData, saveStream }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [modalVisible, setModalVisible] = useState(false);
  const [displayAspectRatio, setDisplayAspectRatio] = useState('auto');
  const [savedDisplayAspectRatio, setSavedDisplayAspectRatio] = useState('auto');
  // Accordion expanded state for StreamConfigModal sections
  const [expandedSections, setExpandedSections] = useState({
    basic: true,
    recording: false,
    detection: false,
    zones: false,
    motion: false,
    ptz: false,
    advanced: false
  });

  const toggleSection = (section) => {
    setExpandedSections(prev => ({
      ...prev,
      [section]: !prev[section]
    }));
  };

  // Default stream state
  const [currentStream, setCurrentStream] = useState({
    name: '',
    url: '',
    secondaryUrl: '',
    adminUrl: '',
    enabled: true,
    streamingEnabled: true,
    width: 1280,
    height: 720,
    fps: 15,
    codec: 'h264',
    protocol: '0',
    priority: '5',
    segment: 60,
    record: true,
    recordAudio: false,
    recordingQuality: 'high',
    backchannelEnabled: false,
    // ONVIF capability flag
    isOnvif: false,
    // ONVIF credentials (for cameras that require authentication)
    onvifUsername: '',
    onvifPassword: '',
    onvifProfile: '',
    onvifPort: 0,
    // AI Detection recording
    detectionEnabled: false,
    detectionModel: '',
    detectionThreshold: 50,
    detectionInterval: 10,
    preBuffer: 10,
    postBuffer: 30,
    detectionZones: [],
    // Detection object filter defaults
    detectionObjectFilter: 'none',
    detectionObjectFilterList: '',
    // Motion (ONVIF) recording defaults
    motionRecordingEnabled: false,
    motionPreBuffer: 5,
    motionPostBuffer: 10,
    motionMaxDuration: 300,
    motionRetentionDays: 7,
    motionCodec: 'h264',
    motionQuality: 'medium',
    // PTZ control settings
    ptzEnabled: false,
    ptzMaxX: 0,
    ptzMaxY: 0,
    ptzMaxZ: 0,
    ptzHasHome: false,
    // Retention policy settings
    retentionDays: 1,
    detectionRetentionDays: 1,
    maxStorageMb: 0,
    // Recording schedule
    recordOnSchedule: false,
    recordingSchedule: Array(168).fill(true),
    // Tags
    tags: '',
    // Cross-stream motion trigger: name of another stream whose ONVIF motion
    // events trigger recording on this stream (e.g., PTZ slaved to fixed wide lens)
    motionTriggerSource: ''
  });
  const [isEditing, setIsEditing] = useState(false);
  // Result of the Test button next to the stream URL field
  const [urlProbe, setUrlProbe] = useState({ status: 'idle' });
  // Folder a newly added camera goes into ('' = none)
  const [newCameraFolderId, setNewCameraFolderId] = useState('');
  const probeAbortRef = useRef(null);
  const [isCloning, setIsCloning] = useState(false);

  // Handle form submission
  const handleSubmit = (e) => {
    e.preventDefault();

    // Prepare stream data for API
    const streamData = {
      name: currentStream.name.trim(),
      originalName: isEditing ? currentStream.originalName : undefined,
      url: currentStream.url,
      secondary_url: currentStream.secondaryUrl || '',
      admin_url: currentStream.adminUrl || '',
      enabled: currentStream.enabled,
      streaming_enabled: currentStream.streamingEnabled,
      width: parseInt(currentStream.width, 10) || 0,
      height: parseInt(currentStream.height, 10) || 0,
      fps: parseInt(currentStream.fps, 10) || 0,
      codec: currentStream.codec || 'h264',
      protocol: parseInt(currentStream.protocol, 10),
      priority: parseInt(currentStream.priority, 10),
      segment_duration: parseInt(currentStream.segment, 10),
      record: currentStream.record,
      detection_based_recording: currentStream.detectionEnabled,
      detection_model: currentStream.detectionModel,
      // Persist ONVIF flag expected by backend (camelCase key)
      isOnvif: !!currentStream.isOnvif,
      // ONVIF credentials (for motion detection, PTZ, etc.)
      onvif_username: currentStream.onvifUsername || '',
      onvif_password: currentStream.onvifPassword || '',
      onvif_profile: currentStream.onvifProfile || '',
      onvif_port: parseInt(currentStream.onvifPort, 10) || 0,
      detection_threshold: parseInt(currentStream.detectionThreshold, 10),
      detection_interval: parseInt(currentStream.detectionInterval, 10),
      pre_detection_buffer: parseInt(currentStream.preBuffer, 10),
      post_detection_buffer: parseInt(currentStream.postBuffer, 10),
      record_audio: currentStream.recordAudio,
      recording_quality: currentStream.recordingQuality === 'low' && currentStream.secondaryUrl ? 'low' : 'high',
      backchannel_enabled: currentStream.backchannelEnabled,
      // PTZ control settings
      ptz_enabled: !!currentStream.ptzEnabled,
      ptz_max_x: parseInt(currentStream.ptzMaxX, 10) || 0,
      ptz_max_y: parseInt(currentStream.ptzMaxY, 10) || 0,
      ptz_max_z: parseInt(currentStream.ptzMaxZ, 10) || 0,
      ptz_has_home: !!currentStream.ptzHasHome,
      // Detection object filter settings
      detection_object_filter: currentStream.detectionObjectFilter || 'none',
      detection_object_filter_list: currentStream.detectionObjectFilterList || '',
      // Retention policy settings
      retention_days: parseInt(currentStream.retentionDays, 10) || 0,
      detection_retention_days: parseInt(currentStream.detectionRetentionDays, 10) || 0,
      max_storage_mb: parseInt(currentStream.maxStorageMb, 10) || 0,
      // Recording schedule
      record_on_schedule: !!currentStream.recordOnSchedule,
      recording_schedule: normalizeRecordingSchedule(
        currentStream.recordingSchedule,
        currentStream.recordOnSchedule
      ),
      // Tags
      tags: currentStream.tags || '',
      // Cross-stream motion trigger source
      motion_trigger_source: currentStream.motionTriggerSource || ''
    };

    // When editing, set is_deleted to false to allow undeleting soft-deleted streams
    if (isEditing) {
      streamData.is_deleted = false;
    }

    // Use mutation to save stream and then handle motion config if applicable
    const savedStreamName = streamData.name;
    saveStream({
      streamData,
      isEditing,
      folderId: newCameraFolderId,
      aspectRatio: displayAspectRatio !== savedDisplayAspectRatio ? displayAspectRatio : undefined
    }, {
      onSuccess: async () => {
        closeModal();
        try {
          if (currentStream.isOnvif) {
            const motionUrl = `/api/motion/config/${encodeURIComponent(currentStream.name)}`;
            if (currentStream.motionRecordingEnabled) {
              const body = {
                enabled: true,
                pre_buffer_seconds: parseInt(currentStream.motionPreBuffer, 10),
                post_buffer_seconds: parseInt(currentStream.motionPostBuffer, 10),
                max_file_duration: parseInt(currentStream.motionMaxDuration, 10),
                codec: currentStream.motionCodec,
                quality: currentStream.motionQuality,
                retention_days: parseInt(currentStream.motionRetentionDays, 10)
              };
              await fetchJSON(motionUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                timeout: 15000
              });
            } else {
              // Delete motion config if disabling
              await fetchJSON(motionUrl, {
                method: 'DELETE',
                timeout: 15000
              });
            }
          }
        } catch (err) {
          showStatusMessage(t('streams.motionConfigSaveFailed', { message: err.message }), 'error', 5000);
        }
        // Ensure both list and details are refreshed after save
        await queryClient.invalidateQueries({ queryKey: ['stream-full', savedStreamName] });
        queryClient.invalidateQueries({ queryKey: ['streams'] });
      }
    });
  };

  const resetUrlProbe = () => {
    probeAbortRef.current?.abort();
    probeAbortRef.current = null;
    setUrlProbe({ status: 'idle' });
  };

  // Test button next to the stream URL: probe the stream and, if it can be
  // read, fill in resolution, fps and codec from what the camera sends.
  const testStreamUrl = async () => {
    const url = (currentStream.url || '').trim();
    const key = getStreamProbeKey(currentStream);

    if (!isProbeableStreamUrl(url)) {
      setUrlProbe({
        status: 'failed',
        key,
        message: 'Enter a complete RTSP URL, for example rtsp://user:password@192.168.1.10:554/stream',
      });
      return;
    }

    probeAbortRef.current?.abort();
    const controller = new AbortController();
    probeAbortRef.current = controller;
    setUrlProbe({ status: 'detecting', key });

    try {
      const data = await fetchJSON('/api/streams/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url,
          protocol: parseInt(currentStream.protocol, 10),
          onvif_username: currentStream.isOnvif ? currentStream.onvifUsername : undefined,
          onvif_password: currentStream.isOnvif ? currentStream.onvifPassword : undefined,
        }),
        signal: controller.signal,
        timeout: 20000,
        retries: 0,
      });
      if (controller.signal.aborted) {
        return;
      }
      if (data?.success && data.info) {
        const fields = detectedInfoToFormFields(data.info);
        if (Object.keys(fields).length > 0) {
          setCurrentStream(prev => ({ ...prev, ...fields }));
        }
        setUrlProbe({ status: 'detected', key, summary: formatDetectedSummary(fields) });
      } else {
        setUrlProbe({
          status: 'failed',
          key,
          message: data?.message || 'Could not read the stream',
          detail: data?.detail,
        });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setUrlProbe({ status: 'failed', key, message: error.message });
      }
    } finally {
      if (probeAbortRef.current === controller) {
        probeAbortRef.current = null;
      }
    }
  };

  const visibleUrlProbe = urlProbe.status !== 'idle' && urlProbe.key === getStreamProbeKey(currentStream)
    ? urlProbe
    : { status: 'idle' };

  // Trigger a simulated ONVIF motion event for the current stream
  const triggerTestMotionEvent = async () => {
    if (!currentStream?.name) {
      showStatusMessage(t('streams.setStreamNameAndSaveBeforeTestingMotion'), 'error', 5000);
      return;
    }
    if (!currentStream?.isOnvif) {
      showStatusMessage(t('streams.enableOnvifCameraFirst'), 'error', 5000);
      return;
    }
    try {
      // Ensure the server has motion recording enabled with current UI settings
      if (currentStream.motionRecordingEnabled) {
        const motionUrl = `/api/motion/config/${encodeURIComponent(currentStream.name)}`;
        const body = {
          enabled: true,
          pre_buffer_seconds: parseInt(currentStream.motionPreBuffer, 10),
          post_buffer_seconds: parseInt(currentStream.motionPostBuffer, 10),
          max_file_duration: parseInt(currentStream.motionMaxDuration, 10),
          codec: currentStream.motionCodec,
          quality: currentStream.motionQuality,
          retention_days: parseInt(currentStream.motionRetentionDays, 10)
        };
        await fetchJSON(motionUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          timeout: 10000
        });
      }

      // Now fire the test motion event
      const data = await fetchJSON(`/api/motion/test/${encodeURIComponent(currentStream.name)}`, {
        method: 'POST',
        timeout: 15000
      });
      if (data?.success) {
        showStatusMessage(t('streams.testMotionEventTriggeredSuccessfully'), 'success', 3000);
      } else {
        showStatusMessage(t('streams.testMotionEventFailed', { message: data?.message || t('common.unknown') }), 'error', 5000);
      }
    } catch (err) {
      showStatusMessage(t('streams.errorTriggeringTestMotion', { message: err.message }), 'error', 5000);
    }
  };


  // Open edit stream modal
  const openEditStreamModal = async (streamId) => {
    try {
      // Use queryClient to fetch stream details (force fresh)
      const data = await queryClient.fetchQuery({
        queryKey: ['stream-full', streamId],
        queryFn: async () => {
          const response = await fetch(`/api/streams/${encodeURIComponent(streamId)}/full`);
          if (!response.ok) {
            throw new Error(`HTTP error ${response.status}`);
          }
          return response.json();
        },
        staleTime: 0 // Always fetch fresh when opening modal
      });
      const stream = data.stream || {};
      const motion = data.motion_config || null;

      setCurrentStream(buildStreamFormState(stream, motion));
      const currentAspect = cameraDisplayData?.cameras?.[stream.name || streamId]?.aspectRatio || 'auto';
      setDisplayAspectRatio(currentAspect);
      setSavedDisplayAspectRatio(currentAspect);
      resetUrlProbe();
      setIsEditing(true);
      setModalVisible(true);
    } catch (error) {
      console.error('Error loading stream details:', error);
      showStatusMessage(t('streams.errorLoadingStreamDetails', { message: error.message }));
    }
  };

  // Open clone stream modal — pre-fills from an existing stream but treats as a new one
  const openCloneStreamModal = async (streamId) => {
    if (!canCreateStreams) {
      showStatusMessage(t('streams.createStreamForbidden'), 'error', 5000);
      return;
    }
    try {
      await queryClient.invalidateQueries({ queryKey: ['stream-full', streamId] });
      const data = await queryClient.fetchQuery({
        queryKey: ['stream-full', streamId],
        queryFn: async () => {
          const response = await fetch(`/api/streams/${encodeURIComponent(streamId)}/full`);
          if (!response.ok) {
            throw new Error(`HTTP error ${response.status}`);
          }
          return response.json();
        },
        staleTime: 0
      });
      const stream = data.stream || {};
      const motion = data.motion_config || null;

      setCurrentStream(buildStreamFormState(stream, motion, {
        name: `${t('streams.copyOf')} ${stream.name || streamId}`,
        resetVideo: true,
        detectionZones: [],
      }));
      resetUrlProbe();
      setIsEditing(false);
      setIsCloning(true);
      setModalVisible(true);
    } catch (error) {
      console.error('Error loading stream details for clone:', error);
      showStatusMessage(t('streams.errorLoadingStreamDetails', { message: error.message }));
    }
  };

  // Close modal
  const closeModal = () => {
    resetUrlProbe();
    setNewCameraFolderId('');
    setModalVisible(false);
    setIsEditing(false);
    setIsCloning(false);
  };

  // Handle form input change
  const handleInputChange = (e) => {
    const { name, value, type, checked } = e.target;

    // Special handling for detection model changes
    if (name === 'detectionModel') {
      if (value === 'custom-api') {
        // When switching to custom API, initialize with empty URL
        setCurrentStream(prev => ({
          ...prev,
          detectionModel: ''
        }));
        return;
      }

      if (value === 'motion') {
        // Built-in motion is a direct frame-difference detector, not an AI
        // model. Give it a motion-friendly default sensitivity instead of the
        // generic AI threshold so users get immediate motion-triggered clips.
        setCurrentStream(prev => ({
          ...prev,
          detectionModel: value,
          detectionThreshold:
            Number.isFinite(Number(prev.detectionThreshold)) && Number(prev.detectionThreshold) !== 50
              ? prev.detectionThreshold
              : 15
        }));
        return;
      }
    }

    // Special handling for custom API URL input
    if (name === 'customApiUrl') {
      setCurrentStream(prev => ({
        ...prev,
        detectionModel: value
      }));
      return;
    }

    setCurrentStream(prev => ({
      ...prev,
      [name]: type === 'checkbox' ? checked : value
    }));
  };

  // Handle threshold change
  const handleThresholdChange = (e) => {
    const value = e.target.value;
    setCurrentStream(prev => ({
      ...prev,
      detectionThreshold: value
    }));
  };

  // Load detection models
  const loadDetectionModels = () => {
    queryClient.invalidateQueries({ queryKey: ['detectionModels'] });
  };

  return {
    modalVisible,
    openEditStreamModal,
    openCloneStreamModal,
    modalProps: {
      isEditing,
      isCloning,
      currentStream,
      expandedSections,
      onToggleSection: toggleSection,
      onInputChange: handleInputChange,
      onThresholdChange: handleThresholdChange,
      onTestUrl: testStreamUrl,
      urlProbe: visibleUrlProbe,
      folderId: newCameraFolderId,
      onFolderChange: setNewCameraFolderId,
      displayAspectRatio,
      onDisplayAspectRatioChange: setDisplayAspectRatio,
      onTestMotion: triggerTestMotionEvent,
      onSave: handleSubmit,
      onClose: closeModal,
      onRefreshModels: loadDetectionModels
    }
  };
}
