/**
 * Edit User Modal Component
 */

import { USER_ROLE_KEYS } from './UserRoles.js';
import { formatAccessTag } from './userGroups.js';
import { useI18n } from '../../../i18n.js';
import {
  Badge, Button, Checkbox, Dialog, DialogBody, DialogFooter, Field, Input, PasswordInput, Select, Textarea,
} from '../../ui/index.js';

/**
 * Edit User Modal Component
 * @param {Object} props - Component props
 * @param {Object} props.currentUser - Current user being edited
 * @param {Object} props.formData - Form data for editing a user
 * @param {Function} props.handleInputChange - Function to handle input changes
 * @param {Function} props.handleEditUser - Function to handle user editing
 * @param {Function} props.onClose - Function to close the modal
 * @returns {JSX.Element} Edit user modal
 */
export function EditUserModal({
  currentUser,
  formData,
  handleInputChange,
  handleEditUser,
  handleClearLoginLockout,
  isClearingLoginLockout = false,
  onClose,
  title,
  submitLabel,
  showPasswordField = true,
  showRoleField = true,
  showActiveField = true,
  showPasswordLockField = true,
  showAllowedTagsField = true,
  showAllowedLoginCidrsField = true,
  showClearLoginLockoutButton = true,
}) {
  const { t } = useI18n();

  const resolvedSubmitLabel = submitLabel || t('users.updateUser');
  const resolvedTitle = title || t('users.editUserNamed', { username: currentUser.username });
  const allowedLoginCidrsPlaceholder = `${t('common.example')}
192.168.1.25
192.168.1.0/24
2001:db8::1
${t('users.allowedLoginCidrsPlaceholderTail')}`;
  const allowedTags = (formData.allowed_tags || '').split(',').map((tag) => tag.trim()).filter(Boolean);

  const handleSubmit = (e) => {
    e.preventDefault();
    e.stopPropagation();
    handleEditUser(e);
  };

  return (
    <Dialog as="form" size="md" title={resolvedTitle} onClose={onClose} dismissOnBackdrop onSubmit={handleSubmit}>
      <DialogBody className="space-y-4">
        <Field label={t('fields.username')} htmlFor="username">
          <Input id="username" type="text" name="username" value={formData.username} onChange={handleInputChange} required />
        </Field>

        {showPasswordField && (
          <Field label={t('users.passwordKeepCurrent')} htmlFor="password">
            <PasswordInput id="password" name="password" placeholder="" value={formData.password} onChange={handleInputChange} />
          </Field>
        )}

        <Field label={t('fields.email')} htmlFor="email">
          <Input id="email" type="email" name="email" value={formData.email} onChange={handleInputChange} />
        </Field>

        {showRoleField && (
          <Field label={t('fields.role')} htmlFor="role">
            <Select id="role" name="role" value={formData.role} onChange={handleInputChange}>
              {Object.entries(USER_ROLE_KEYS).map(([value, key]) => (
                <option key={value} value={value}>{t(key)}</option>
              ))}
            </Select>
          </Field>
        )}

        {showActiveField && (
          <Checkbox label={t('users.active')} name="is_active" checked={formData.is_active} onChange={handleInputChange} />
        )}

        {showPasswordLockField && (
          <div>
            <Checkbox label={t('users.lockPasswordChanges')} name="password_change_locked"
              checked={formData.password_change_locked} onChange={handleInputChange} />
            <p className="field-hint ml-6">{t('users.lockPasswordChangesHelp')}</p>
          </div>
        )}

        {showAllowedTagsField && (
          <Field label={t('users.userGroups')} htmlFor="allowed_tags" hint={t('users.allowedTagsHelp')}>
            <Input id="allowed_tags" type="text" name="allowed_tags" value={formData.allowed_tags || ''}
              onChange={handleInputChange} placeholder={t('users.allowedTagsPlaceholder')} maxLength={255} />
            {allowedTags.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {allowedTags.map((tag) => <Badge key={tag} tone="info">{formatAccessTag(tag)}</Badge>)}
              </div>
            )}
          </Field>
        )}

        {showAllowedLoginCidrsField && (
          <Field label={<>{t('users.allowedLoginIpRanges')} <span className="font-normal text-muted-foreground">(CIDR)</span></>}
            htmlFor="allowed_login_cidrs" hint={t('users.allowedLoginCidrsHelp')}>
            <Textarea id="allowed_login_cidrs" name="allowed_login_cidrs" value={formData.allowed_login_cidrs || ''}
              onChange={handleInputChange} placeholder={allowedLoginCidrsPlaceholder} rows={4} maxLength={1023} />
          </Field>
        )}
      </DialogBody>

      <DialogFooter align={showClearLoginLockoutButton ? 'between' : 'end'}>
        {showClearLoginLockoutButton && (
          <Button onClick={handleClearLoginLockout} loading={isClearingLoginLockout} disabled={isClearingLoginLockout}>
            {isClearingLoginLockout ? t('users.clearingLoginLockout') : t('users.clearLoginLockout')}
          </Button>
        )}
        <div className="flex gap-3">
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary">{resolvedSubmitLabel}</Button>
        </div>
      </DialogFooter>
    </Dialog>
  );
}
