import { useI18n } from '../../../i18n.js';
import { Button, Dialog, DialogBody, DialogFooter, Field, Icon, Input } from '../../ui/index.js';

/**
 * API Key Modal Component
 * @param {Object} props - Component props
 * @param {Object} props.currentUser - Current user for API key generation
 * @param {string} props.newApiKey - Newly generated API key
 * @param {Function} props.handleGenerateApiKey - Function to handle API key generation
 * @param {Function} props.copyApiKey - Function to copy API key to clipboard
 * @param {Function} props.onClose - Function to close the modal
 * @returns {JSX.Element} API key modal
 */
export function ApiKeyModal({ currentUser, newApiKey, handleGenerateApiKey, copyApiKey, onClose }) {
  const { t } = useI18n();

  // A new key is shown only once: once it is on screen, only the button closes the dialog
  const keyShown = Boolean(newApiKey) && newApiKey !== t('users.generatingApiKey');

  return (
    <Dialog size="md" title={t('users.apiKeyFor', { username: currentUser.username })} onClose={onClose}
      closeOnEscape={!keyShown} dismissOnBackdrop={!keyShown}>
      <DialogBody>
        {newApiKey ? (
          <Field label={t('users.apiKey')} htmlFor="api-key-value" hint={t('users.apiKeyShownOnce')}>
            <div class="flex gap-2">
              <Input id="api-key-value" class="font-mono" type="text" value={newApiKey} readOnly />
              <Button variant="primary" icon={<Icon name="copy" />} onClick={copyApiKey}>{t('common.copy')}</Button>
            </div>
          </Field>
        ) : (
          <div class="space-y-4">
            <p>{t('users.generateApiKeyDescription')}</p>
            <Button variant="primary" class="w-full" onClick={handleGenerateApiKey}>{t('users.generateNewApiKey')}</Button>
          </div>
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant={keyShown ? 'primary' : 'secondary'} onClick={onClose}>
          {keyShown ? t('common.done') : t('common.close')}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
