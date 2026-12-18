import { formatQuotaGiB, quotaBytes } from '../../../../utils/recording-quota.js';
import { cameraSchedule, sameSchedule, scheduleFields, SCHEDULE_PRESETS } from '../../../../utils/recording-schedule.js';
import { quotaLowered } from '../../../../utils/recording-policy.js';
import { previewRecordingPolicy } from '../../recording/RecordingImpact.jsx';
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
    // The saved policy, so an edit sends only a changed schedule and asks
    // before shortening retention or lowering the limit
    savedPolicy: {
      retentionDays: stream.retention_days ?? -1,
      quota: stream.max_storage_bytes || '0',
      schedule: cameraSchedule(stream),
    },
    profiles: resetVideo ? undefined : stream.profiles,
    protocol: (stream.protocol != null ? stream.protocol : 0).toString(),
    priority: (stream.priority != null ? stream.priority : 5).toString(),
    record: !resetVideo && !!stream.record,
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
    detectionEnabled: !resetVideo && !!stream.detection_based_recording,
    detectionModel: stream.detection_model || '',
    recordAudio: stream.record_audio !== undefined ? stream.record_audio : true,
    // Which stream is recorded: main (high) or sub (low). Live View picks its own per tile.
    recordingQuality: stream.recording_quality === 'low' ? 'low' : 'high',
    backchannelEnabled: stream.backchannel_enabled !== undefined ? stream.backchannel_enabled : false,
    motionRecordingEnabled: !resetVideo && motion ? !!motion.enabled : false,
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
    retentionDays: stream.retention_days ?? -1,
    maxStorageGiB: formatQuotaGiB(stream.max_storage_bytes),
    recordingSchedule: cameraSchedule(stream),
    tags: stream.tags || '',
    motionTriggerSource: resetVideo ? '' : (stream.motion_trigger_source || '')
  };
}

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

  // Default stream state
  const [currentStream, setCurrentStream] = useState({
    name: '',
    url: '',
    secondaryUrl: '',
    adminUrl: '',
    enabled: true,
    streamingEnabled: true,
    protocol: '0',
    priority: '5',
    record: false,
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
    retentionDays: -1,
    maxStorageGiB: '0',
    // Recording schedule
    recordingSchedule: SCHEDULE_PRESETS[0].hours,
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
  // A policy change waiting on the user's answer: {impact, lowered, streamData}
  const [policyReview, setPolicyReview] = useState(null);
  const [isCheckingPolicy, setIsCheckingPolicy] = useState(false);

  // Handle form submission
  const saveMotion = (motionUrl, timeout) => {
    const body = {
      enabled: true,
      pre_buffer_seconds: parseInt(currentStream.motionPreBuffer, 10),
      post_buffer_seconds: parseInt(currentStream.motionPostBuffer, 10),
      max_file_duration: parseInt(currentStream.motionMaxDuration, 10),
      codec: currentStream.motionCodec,
      quality: currentStream.motionQuality,
      retention_days: parseInt(currentStream.motionRetentionDays, 10)
    };
    return fetchJSON(motionUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      timeout
    });
  };

  const handleSubmit = async (e) => {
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
      protocol: parseInt(currentStream.protocol, 10),
      priority: parseInt(currentStream.priority, 10),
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
      retention_days: currentStream.retentionDays === '' ? null : Number(currentStream.retentionDays),
      max_storage_bytes: quotaBytes(currentStream.maxStorageGiB),
      // Recording schedule: an untouched one is left as it was saved
      ...(isEditing && sameSchedule(currentStream.savedPolicy.schedule, currentStream.recordingSchedule)
        ? {} : scheduleFields(currentStream.recordingSchedule)),
      // Tags
      tags: currentStream.tags || '',
      // Cross-stream motion trigger source
      motion_trigger_source: currentStream.motionTriggerSource || ''
    };

    // When editing, set is_deleted to false to allow undeleting soft-deleted streams
    if (isEditing) {
      streamData.is_deleted = false;
    }

    // A new camera has no footage to lose
    const saved = currentStream.savedPolicy;
    const daysChanged = !isEditing || streamData.retention_days !== saved.retentionDays;
    const quotaChanged = !isEditing || streamData.max_storage_bytes !== saved.quota;
    if (!daysChanged) delete streamData.retention_days;
    if (!quotaChanged) delete streamData.max_storage_bytes;
    if (isEditing && (daysChanged || quotaChanged)) {
      setIsCheckingPolicy(true);
      try {
        const impact = await previewRecordingPolicy({
          retention_days: streamData.retention_days,
          max_storage_bytes: streamData.max_storage_bytes,
          enabled: !!streamData.enabled,
          record: !!streamData.record,
          detection_based_recording: !!streamData.detection_based_recording,
        }, currentStream.originalName);
        const lowered = quotaChanged && quotaLowered(saved.quota, streamData.max_storage_bytes);
        if (impact.retention_reduced || lowered) {
          setPolicyReview({ impact, lowered, streamData });
          return;
        }
      } catch (error) {
        showStatusMessage(t('recording.previewFailed', { message: error.message }), 'error', 6000);
        return;
      } finally {
        setIsCheckingPolicy(false);
      }
    }
    submitStream(streamData);
  };

  const confirmPolicyReview = () => {
    const { impact, streamData } = policyReview;
    submitStream(impact.retention_reduced ? { ...streamData, confirm_retention_reduction: true } : streamData);
  };

  const submitStream = (streamData) => {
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
        // Hidden for this version: the server has no /api/motion/config endpoint,
        // so this call only produced a "Motion config save failed" error.
        // try {
        //   if (currentStream.isOnvif) {
        //     const motionUrl = `/api/motion/config/${encodeURIComponent(currentStream.name)}`;
        //     if (currentStream.motionRecordingEnabled) {
        //       await saveMotion(motionUrl, 15000);
        //     } else {
        //       // Delete motion config if disabling
        //       await fetchJSON(motionUrl, {
        //         method: 'DELETE',
        //         timeout: 15000
        //       });
        //     }
        //   }
        // } catch (err) {
        //   showStatusMessage(t('streams.motionConfigSaveFailed', { message: err.message }), 'error', 5000);
        // }
        // Ensure both list and details are refreshed after save
        await queryClient.invalidateQueries({ queryKey: ['stream-full', savedStreamName] });
        queryClient.invalidateQueries({ queryKey: ['streams'] });
      },
      onSettled: () => setPolicyReview(null)
    });
  };

  const resetUrlProbe = () => {
    probeAbortRef.current?.abort();
    probeAbortRef.current = null;
    setUrlProbe({ status: 'idle' });
  };

  // A connection test is a preview only. Readers own the saved metadata.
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
        await saveMotion(motionUrl, 10000);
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


  const loadStream = async (streamId) => {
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
    return { stream, motion };
  };

  // Open edit stream modal
  const openEditStreamModal = async (streamId) => {
    try {
      const { stream, motion } = await loadStream(streamId);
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
      const { stream, motion } = await loadStream(streamId);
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
    setPolicyReview(null);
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
      isCheckingPolicy,
      policyReview,
      onPolicyConfirm: confirmPolicyReview,
      onPolicyCancel: () => setPolicyReview(null),
      onClose: closeModal,
      onRefreshModels: loadDetectionModels
    }
  };
}
