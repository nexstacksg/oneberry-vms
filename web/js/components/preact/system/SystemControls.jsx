/**
 * SystemControls Component
 * Provides system restart control with a styled modal
 */

import { useState } from 'preact/hooks';
import { RestartModal } from './RestartModal.jsx';
import { useI18n } from '../../../i18n.js';

/**
 * SystemControls component
 * @param {Object} props Component props
 * @param {Function} props.onRestartConfirm Function to call when restart is confirmed
 * @param {boolean} props.isRestarting Whether lightNVR is currently restarting
 * @param {boolean} props.canControlSystem Whether the user has permission to control the system
 * @returns {JSX.Element} SystemControls component
 */
export function SystemControls({ onRestartConfirm, isRestarting, canControlSystem = true }) {
  const [showRestartModal, setShowRestartModal] = useState(false);
  const { t } = useI18n();

  const handleRestartClick = () => {
    setShowRestartModal(true);
  };

  const handleRestartConfirm = () => {
    if (onRestartConfirm) {
      onRestartConfirm();
    }
  };

  const handleCloseModal = () => {
    if (!isRestarting) {
      setShowRestartModal(false);
    }
  };

  return (
    <>
      {canControlSystem && (
        <button
          id="restart-btn"
          className="btn btn-sm btn-warning"
          style={{ '--tw-ring-color': 'hsl(var(--warning))' }}
          onClick={handleRestartClick}
          disabled={isRestarting}
        >
          {t('system.restartLightNvr')}
        </button>
      )}

      <RestartModal
        isOpen={showRestartModal}
        onClose={handleCloseModal}
        onConfirm={handleRestartConfirm}
        isRestarting={isRestarting}
      />
    </>
  );
}
