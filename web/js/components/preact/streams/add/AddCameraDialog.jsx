/**
 * Add Camera: the one place cameras are added.
 *
 *   Discover (default)  Auto (a network this server is on: ONVIF multicast +
 *                       ONVIF/RTSP sweep) or an IP range. One shared login is
 *                       tried on every camera; any that reject it get their
 *                       own login on the row. Nothing runs until Scan.
 *   Enter address       Name, address and login: ONVIF first (main + sub
 *                       stream), else known RTSP paths; or full RTSP URLs.
 *
 * Cameras are created through POST /api/streams with default settings (record
 * 24/7 from the main stream, no detection); everything else is set later in
 * Edit.
 */

import { useEffect, useState } from 'preact/hooks';
import { Dialog } from '../../../ui/index.js';
import { DiscoverPanel } from './DiscoverPanel.jsx';
import { ManualPanel } from './ManualPanel.jsx';

/**
 * @param {Object} props
 * @param {boolean} props.isOpen
 * @param {Function} props.onClose
 * @param {string[]} props.existingNames          current camera names
 * @param {Object[]} [props.folders]              camera folders ({id, name})
 * @param {Function} props.onCamerasAdded         async (names, folderId) after cameras were created
 * @param {Function} props.onEditCamera           (name) open a camera's Edit settings
 * @param {'discover'|'manual'} [props.initialView]  view to open on (default discover)
 * @param {string} [props.initialHost]            address to fill in the manual view
 * @param {string} [props.initialFolderId]        folder preselected for new cameras
 */
export function AddCameraDialog({
  isOpen, onClose, existingNames = [], folders = [], onCamerasAdded, onEditCamera,
  initialView = 'discover', initialHost = '', initialFolderId = '',
}) {
  const [view, setView] = useState(initialView === 'manual' ? 'manual' : 'discover');

  useEffect(() => {
    if (isOpen) setView(initialView === 'manual' ? 'manual' : 'discover');
  }, [isOpen, initialView]);

  if (!isOpen) return null;

  return (
    // Only the scan results table needs the wide window
    <Dialog size={view === 'discover' ? 'full' : 'lg'} id="add-camera-dialog" title="Add Camera" onClose={onClose}
      description={view === 'discover'
        ? 'Find ONVIF and RTSP cameras on your network, or enter one by address.'
        : 'Add one camera by its address and login.'}>
      {/* Both stay mounted so switching views keeps scan results and typed values */}
      <div className={view === 'discover' ? 'flex flex-col flex-1 min-h-0' : 'hidden'}>
        <DiscoverPanel isOpen={isOpen} existingNames={existingNames} folders={folders} initialFolderId={initialFolderId}
          onCamerasAdded={onCamerasAdded} onEditCamera={onEditCamera} onManual={() => setView('manual')} />
      </div>
      <div className={view === 'manual' ? 'flex flex-col flex-1 min-h-0' : 'hidden'}>
        <ManualPanel existingNames={existingNames} folders={folders} initialHost={initialHost} initialFolderId={initialFolderId}
          onCamerasAdded={onCamerasAdded} onEditCamera={onEditCamera} onBack={() => setView('discover')} />
      </div>
    </Dialog>
  );
}
