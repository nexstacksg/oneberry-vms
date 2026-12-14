/**
 * Add User Modal Component
 */

import { USER_ROLE_KEYS, getUserRoleLabel } from './UserRoles.js';
import { UNRESTRICTED_GROUP_KEY, formatAccessTag } from './userGroups.js';
import { useMemo, useState } from 'preact/hooks';
import { useI18n } from '../../../i18n.js';
import {
  Badge, Button, Checkbox, Chip, Dialog, DialogBody, DialogFooter, Field, Icon, Input, PasswordInput, Select, Textarea,
} from '../../ui/index.js';

const normalizeGroupName = (value) => value.trim().replace(/,/g, ' ').replace(/\s+/g, ' ');
const joinGroupTags = (tags) => tags.filter(Boolean).join(', ');
const ROLE_DETAILS = {
  0: 'Full administrative access across users, streams, recordings, and system settings.',
  1: 'Standard operator access for day-to-day monitoring and user workflows.',
  2: 'Read-only access for viewing without configuration changes.',
  3: 'Programmatic access for integrations, scripts, and automation tasks.',
};

function SectionCard({ eyebrow, title, description, children, className = '' }) {
  return (
    <section className={`rounded-[24px] border border-border bg-background/70 p-5 shadow-sm ${className}`}>
      <div className="mb-4">
        <p className="mb-2 text-micro font-semibold uppercase tracking-[0.18em] text-primary">
          {eyebrow}
        </p>
        <h3 className="text-base font-semibold text-foreground">{title}</h3>
        {description ? (
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {children}
    </section>
  );
}

function ToggleCard({ id, name, checked, onChange, label, description }) {
  return (
    <label
      htmlFor={id}
      className={`flex cursor-pointer items-start gap-3 rounded-2xl border p-4 transition ${
        checked
          ? 'border-primary/35 bg-primary/10 shadow-sm'
          : 'border-border bg-card hover:border-primary/20 hover:bg-background'
      }`}
    >
      <Checkbox id={id} name={name} checked={checked} onChange={onChange} class="mt-0.5" />
      <div className="min-w-0">
        <div className="text-sm font-semibold text-foreground">{label}</div>
        {description ? (
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{description}</p>
        ) : null}
      </div>
    </label>
  );
}

function UserGroupPicker({ groups, selectedTags, onChange }) {
  const { t } = useI18n();
  const [newGroupName, setNewGroupName] = useState('');

  const availableGroups = useMemo(() => {
    const seen = new Set();
    return (Array.isArray(groups) ? groups : [])
      .filter((group) => group?.key && group.key !== UNRESTRICTED_GROUP_KEY)
      .filter((group) => {
        if (seen.has(group.key)) return false;
        seen.add(group.key);
        return true;
      });
  }, [groups]);

  const selectedSet = useMemo(() => new Set(selectedTags), [selectedTags]);
  const customSelectedTags = selectedTags.filter(
    (tag) => !availableGroups.some((group) => group.key === tag)
  );

  const updateTags = (nextTags) => {
    onChange(Array.from(new Set(nextTags.map(normalizeGroupName).filter(Boolean))));
  };

  const toggleGroup = (tag) => {
    if (selectedSet.has(tag)) {
      updateTags(selectedTags.filter((item) => item !== tag));
      return;
    }
    updateTags([...selectedTags, tag]);
  };

  const handleAddGroup = () => {
    const normalized = normalizeGroupName(newGroupName);
    if (!normalized) return;
    updateTags([...selectedTags, normalized]);
    setNewGroupName('');
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border bg-muted/15 p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="text-sm font-semibold text-foreground">{t('users.selectExistingGroups')}</div>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">{t('users.selectExistingGroupsHelp')}</p>
          </div>
          {selectedTags.length > 0 && (
            <Button size="sm" onClick={() => updateTags([])}>
              {t('users.clearUserGroups')}
            </Button>
          )}
        </div>

        {availableGroups.length > 0 ? (
          <div className="mt-4 grid gap-2 sm:grid-cols-2">
            {availableGroups.map((group) => {
              const selected = selectedSet.has(group.key);
              return (
                <button
                  key={group.key}
                  type="button"
                  className={`rounded-2xl border px-3 py-3 text-left transition ${
                    selected
                      ? 'border-primary bg-primary/10 text-foreground shadow-sm'
                      : 'border-border bg-card hover:border-primary/30 hover:bg-background'
                  }`}
                  onClick={() => toggleGroup(group.key)}
                  aria-pressed={selected}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold">{group.label || formatAccessTag(group.key)}</div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {t('users.groupUserCount', { count: group.users?.length || 0 })}
                      </div>
                    </div>
                    <span className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                      selected ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background'
                    }`}>
                      {selected && <Icon name="check" size={12} />}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="mt-4 rounded-xl border border-dashed border-border bg-background px-4 py-3 text-sm text-muted-foreground">
            {t('users.noExistingGroups')}
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-border bg-background/80 p-4">
        <label className="block text-sm font-semibold text-foreground" htmlFor="new-user-group">
          {t('users.createUserGroupInline')}
        </label>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row">
          <Input
            id="new-user-group"
            type="text"
            value={newGroupName}
            onInput={(e) => setNewGroupName(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddGroup();
              }
            }}
            placeholder={t('users.newUserGroupPlaceholder')}
            maxLength={64}
            autoComplete="off"
          />
          <Button class="whitespace-nowrap" onClick={handleAddGroup}>
            {t('users.addGroup')}
          </Button>
        </div>
        <p className="mt-2 text-xs leading-5 text-muted-foreground">{t('users.createUserGroupInlineHelp')}</p>
      </div>

      <div className="ui-card p-4">
        <div className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">
          {t('users.selectedUserGroups')}
        </div>
        {selectedTags.length > 0 ? (
          <div className="mt-3 flex flex-wrap gap-2">
            {selectedTags.map((tag) => (
              <Chip key={tag} removeLabel={`${t('users.removeGroup')}: ${formatAccessTag(tag)}`}
                onRemove={() => updateTags(selectedTags.filter((item) => item !== tag))}>
                {formatAccessTag(tag)}
              </Chip>
            ))}
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">{t('users.allCamerasAccess')}</p>
        )}
        {customSelectedTags.length > 0 && (
          <p className="mt-3 text-xs text-muted-foreground">
            {t('users.customGroupsSelected', { count: customSelectedTags.length })}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Add User Modal Component
 * @param {Object} props - Component props
 * @param {Object} props.formData - Form data for adding a user
 * @param {Function} props.handleInputChange - Function to handle input changes
 * @param {Function} props.handleAddUser - Function to handle user addition
 * @param {Function} props.onClose - Function to close the modal
 * @returns {JSX.Element} Add user modal
 */
export function AddUserModal({ formData, handleInputChange, handleAddUser, onClose, userGroups = [] }) {
  const { t } = useI18n();

  const allowedLoginCidrsPlaceholder = `${t('common.example')}
192.168.1.25
192.168.1.0/24
2001:db8::1
${t('users.allowedLoginCidrsPlaceholderTail')}`;

  const parsedAllowedTags = (formData.allowed_tags || '')
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);

  const handleUserGroupsChange = (nextTags) => {
    handleInputChange({
      target: {
        name: 'allowed_tags',
        type: 'text',
        value: joinGroupTags(nextTags),
      },
    });
  };

  const parsedAllowedCidrs = (formData.allowed_login_cidrs || '')
    .split(/[\n,]+/)
    .map((value) => value.trim())
    .filter(Boolean);

  const selectedRole = String(formData.role ?? 1);
  const roleDescription = ROLE_DETAILS[selectedRole] || ROLE_DETAILS[1];
  const usernamePreview = formData.username?.trim() || 'new-user';
  const emailPreview = formData.email?.trim() || 'No email configured';

  const handleSubmit = (e) => {
    e.preventDefault();
    e.stopPropagation();
    handleAddUser(e);
  };

  return (
    <Dialog as="form" size="2xl" title={t('users.addNewUser')} onClose={onClose} dismissOnBackdrop onSubmit={handleSubmit}
      description="Configure identity, access level, and login restrictions before creating the account.">
      <DialogBody>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(300px,0.95fr)]">
          <div className="space-y-6">
            <SectionCard
              eyebrow="Identity"
              title="Account details"
              description="Set the primary credentials and contact information for this user."
            >
              <div className="grid gap-4 md:grid-cols-2">
                <Field htmlFor="username" label={t('fields.username')}>
                  <Input
                    id="username"
                    type="text"
                    name="username"
                    value={formData.username}
                    onChange={handleInputChange}
                    required
                    aria-required="true"
                    autoComplete="username"
                    autoFocus
                  />
                </Field>

                <Field htmlFor="password" label={t('fields.password')}>
                  <PasswordInput
                    id="password"
                    name="password"
                    placeholder=""
                    value={formData.password}
                    onChange={handleInputChange}
                    required
                    aria-required="true"
                    autoComplete="new-password"
                  />
                </Field>
              </div>

              <div className="mt-4">
                <Field htmlFor="email" label={t('fields.email')}>
                  <Input
                    id="email"
                    type="email"
                    name="email"
                    value={formData.email}
                    onChange={handleInputChange}
                    autoComplete="email"
                  />
                </Field>
              </div>
            </SectionCard>

            <SectionCard
              eyebrow="Access"
              title="User groups and login policy"
              description="Assign camera-access groups and trusted networks when this account should not see everything."
            >
              <div className="space-y-5">
                <Field
                  htmlFor="new-user-group"
                  label={t('users.userGroups')}
                  hint={t('users.allowedTagsHelp')}
                >
                  <UserGroupPicker
                    groups={userGroups}
                    selectedTags={parsedAllowedTags}
                    onChange={handleUserGroupsChange}
                  />
                </Field>

                <Field
                  htmlFor="allowed_login_cidrs"
                  label={`${t('users.allowedLoginIpRanges')} (CIDR)`}
                  hint={t('users.allowedLoginCidrsHelp')}
                >
                  <Textarea
                    class="min-h-[144px] font-mono"
                    id="allowed_login_cidrs"
                    name="allowed_login_cidrs"
                    value={formData.allowed_login_cidrs || ''}
                    onChange={handleInputChange}
                    placeholder={allowedLoginCidrsPlaceholder}
                    rows={5}
                    maxLength={1023}
                  />
                </Field>
              </div>
            </SectionCard>
          </div>

          <div className="space-y-6">
            <SectionCard
              eyebrow="Controls"
              title="Role and security"
              description="Choose how much access this account receives and how it authenticates."
            >
              <div className="space-y-5">
                <Field htmlFor="role" label={t('fields.role')} hint={roleDescription}>
                  <Select id="role" name="role" value={formData.role} onChange={handleInputChange}>
                    {Object.entries(USER_ROLE_KEYS).map(([value, key]) => (
                      <option key={value} value={value}>{t(key)}</option>
                    ))}
                  </Select>
                </Field>

                <div className="space-y-3">
                  <ToggleCard
                    id="is_active"
                    name="is_active"
                    checked={formData.is_active}
                    onChange={handleInputChange}
                    label={t('users.active')}
                    description="Allow this account to sign in immediately after creation."
                  />

                  <ToggleCard
                    id="password_change_locked"
                    name="password_change_locked"
                    checked={formData.password_change_locked}
                    onChange={handleInputChange}
                    label={t('users.lockPasswordChanges')}
                    description={t('users.lockPasswordChangesHelp')}
                  />
                </div>
              </div>
            </SectionCard>

            <SectionCard
              eyebrow="Review"
              title={usernamePreview}
              description={emailPreview}
            >
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
                <div className="ui-card px-4 py-3">
                  <div className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">
                    Role
                  </div>
                  <div className="mt-2 text-sm font-semibold text-foreground">
                    {getUserRoleLabel(t, formData.role)}
                  </div>
                </div>

                <div className="ui-card px-4 py-3">
                  <div className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">
                    Status
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Badge tone={formData.is_active ? 'success' : 'muted'}>
                      {formData.is_active ? t('users.active') : t('users.inactive')}
                    </Badge>
                    {formData.password_change_locked ? (
                      <Badge tone="warning">{t('users.passwordChangesLocked')}</Badge>
                    ) : (
                      <Badge tone="success">{t('users.passwordChangesAllowed')}</Badge>
                    )}
                  </div>
                </div>

                <div className="ui-card px-4 py-3 sm:col-span-2 xl:col-span-1">
                  <div className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">
                    Stream scope
                  </div>
                  <div className="mt-2">
                    {parsedAllowedTags.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {parsedAllowedTags.map((tag) => (
                          <Badge key={tag} tone="info">#{tag}</Badge>
                        ))}
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground">No stream restriction configured.</p>
                    )}
                  </div>
                </div>

                <div className="ui-card px-4 py-3 sm:col-span-2 xl:col-span-1">
                  <div className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">
                    Login networks
                  </div>
                  <div className="mt-2">
                    {parsedAllowedCidrs.length > 0 ? (
                      <div className="space-y-1.5">
                        {parsedAllowedCidrs.slice(0, 4).map((cidr) => (
                          <div key={cidr} className="rounded-xl bg-background px-3 py-2 font-mono text-xs text-foreground">
                            {cidr}
                          </div>
                        ))}
                        {parsedAllowedCidrs.length > 4 ? (
                          <p className="text-xs text-muted-foreground">
                            +{parsedAllowedCidrs.length - 4} more rules
                          </p>
                        ) : null}
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground">No IP restriction configured.</p>
                    )}
                  </div>
                </div>
              </div>
            </SectionCard>
          </div>
        </div>
      </DialogBody>

      <DialogFooter align="between">
        <p className="text-sm text-muted-foreground">
          The account will be created immediately with the selected access policy.
        </p>
        <div className="flex gap-3">
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary">{t('users.addUser')}</Button>
        </div>
      </DialogFooter>
    </Dialog>
  );
}
