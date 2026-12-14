/**
 * LightNVR Web Interface Users View Component
 * Preact component for the user management page
 */

import { useState, useCallback, useEffect, useMemo } from 'preact/hooks';
import { showStatusMessage } from './ToastContainer.jsx';
import { useQuery, useMutation, fetchJSON } from '../../query-client.js';
import { useI18n } from '../../i18n.js';

// Import user components

import { UsersTable } from './users/UsersTable.jsx';
import { UserGroupsPanel } from './users/UserGroupsPanel.jsx';
import { AddUserModal } from './users/AddUserModal.jsx';
import { EditUserModal } from './users/EditUserModal.jsx';
import { DeleteUserModal } from './users/DeleteUserModal.jsx';
import { ApiKeyModal } from './users/ApiKeyModal.jsx';
import { TotpSetupModal } from './users/TotpSetupModal.jsx';
import { ALL_USERS_GROUP_KEY, deriveUserGroups, userMatchesGroup } from './users/userGroups.js';

/**
 * UsersView component
 * @returns {JSX.Element} UsersView component
 */
export function UsersView() {
  const { t } = useI18n();

  // State for modal visibility
  const [activeModal, setActiveModal] = useState(null); // 'add', 'edit', 'delete', 'apiKey', 'totp', or null

  // State for selected user and API key
  const [selectedUser, setSelectedUser] = useState(null);
  const [apiKey, setApiKey] = useState('');
  const [selectedUserGroup, setSelectedUserGroup] = useState(ALL_USERS_GROUP_KEY);

  // Form state for adding/editing users
  const [formData, setFormData] = useState({
    username: '',
    password: '',
    email: '',
    role: 1,
    is_active: true,
    password_change_locked: false,
    allowed_tags: '',
    allowed_login_cidrs: ''
  });

  /**
   * Get auth headers for requests
   * @returns {Object} Headers object with Authorization if available
   */
  const getAuthHeaders = useCallback(() => {
    const auth = localStorage.getItem('auth');
    return auth ? { 'Authorization': 'Basic ' + auth } : {};
  }, []);

  // Fetch users using useQuery
  const {
    data: usersData,
    isLoading: loading,
    error,
    refetch: refetchUsers
  } = useQuery(
    ['users'],
    '/api/auth/users',
    {
      headers: getAuthHeaders(),
      cache: 'no-store',
      timeout: 15000, // 15 second timeout
      retries: 2,     // Retry twice
      retryDelay: 1000 // 1 second between retries
    }
  );

  // Extract users array from response
  const users = usersData?.users || [];
  const userGroups = useMemo(() => deriveUserGroups(users), [users]);
  const filteredUsers = useMemo(
    () => users.filter((user) => userMatchesGroup(user, selectedUserGroup)),
    [users, selectedUserGroup]
  );
  const activeUserCount = useMemo(
    () => users.filter((user) => user.is_active).length,
    [users]
  );
  const adminUserCount = useMemo(
    () => users.filter((user) => Number(user.role) === 0).length,
    [users]
  );

  useEffect(() => {
    if (
      selectedUserGroup !== ALL_USERS_GROUP_KEY &&
      !userGroups.some((group) => group.key === selectedUserGroup)
    ) {
      setSelectedUserGroup(ALL_USERS_GROUP_KEY);
    }
  }, [selectedUserGroup, userGroups]);

  const renderPageHeader = (actionButton = null) => (
    <div className="ui-card page-header mb-5 p-4">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">{t('users.userManagement')}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Manage operator access, roles, API keys, and multi-factor authentication.
          </p>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="grid grid-cols-3 overflow-hidden rounded-lg border border-border bg-background text-center shadow-sm">
            <div className="min-w-[5.25rem] px-3 py-2">
              <div className="text-lg font-semibold leading-none">{users.length}</div>
              <div className="mt-1 text-micro uppercase text-muted-foreground">Users</div>
            </div>
            <div className="min-w-[5.25rem] border-x border-border px-3 py-2">
              <div className="text-lg font-semibold leading-none text-success">{activeUserCount}</div>
              <div className="mt-1 text-micro uppercase text-muted-foreground">{t('users.active')}</div>
            </div>
            <div className="min-w-[5.25rem] px-3 py-2">
              <div className="text-lg font-semibold leading-none">{adminUserCount}</div>
              <div className="mt-1 text-micro uppercase text-muted-foreground">Admins</div>
            </div>
          </div>
          {actionButton}
        </div>
      </div>
    </div>
  );

  // Handler for the add user button
  const handleAddUserClick = useCallback(() => {
    // Reset form data for new user
    setFormData({
      username: '',
      password: '',
      email: '',
      role: 1,
      is_active: true,
      password_change_locked: false,
      allowed_tags: '',
      allowed_login_cidrs: ''
    });
    setActiveModal('add');
  }, []);

  /**
   * Handle form input changes
   * @param {Event} e - Input change event
   */
  const handleInputChange = useCallback((e) => {
    const { name, value, type, checked } = e.target;

    setFormData(prevData => ({
      ...prevData,
      [name]: type === 'checkbox' ? checked : (name === 'role' ? parseInt(value, 10) : value)
    }));
  }, []);

  // Add user mutation
  const addUserMutation = useMutation({
    mutationFn: async (userData) => {
      return await fetchJSON('/api/auth/users', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders()
        },
        body: JSON.stringify(userData),
        timeout: 15000, // 15 second timeout
        retries: 1,     // Retry once
        retryDelay: 1000 // 1 second between retries
      });
    },
    onSuccess: () => {
      // Close modal and show success message
      setActiveModal(null);
      showStatusMessage(t('users.userAdded'), 'success', 5000);

      // Refresh users list
      refetchUsers();
    },
    onError: (error) => {
      console.error('Error adding user:', error);
      showStatusMessage(t('users.userAddError', { message: error.message }), 'error', 8000);
    }
  });

  // Edit user mutation
  const editUserMutation = useMutation({
    mutationFn: async ({ userId, userData }) => {
      return await fetchJSON(`/api/auth/users/${userId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders()
        },
        body: JSON.stringify(userData),
        timeout: 15000, // 15 second timeout
        retries: 1,     // Retry once
        retryDelay: 1000 // 1 second between retries
      });
    },
    onSuccess: () => {
      // Close modal and show success message
      setActiveModal(null);
      showStatusMessage(t('users.userUpdated'), 'success', 5000);

      // Refresh users list
      refetchUsers();
    },
    onError: (error) => {
      console.error('Error updating user:', error);
      showStatusMessage(t('users.userUpdateError', { message: error.message }), 'error', 8000);
    }
  });

  // Delete user mutation
  const deleteUserMutation = useMutation({
    mutationFn: async (userId) => {
      return await fetchJSON(`/api/auth/users/${userId}`, {
        method: 'DELETE',
        headers: getAuthHeaders(),
        timeout: 15000, // 15 second timeout
        retries: 1,     // Retry once
        retryDelay: 1000 // 1 second between retries
      });
    },
    onSuccess: () => {
      // Close modal and show success message
      setActiveModal(null);
      showStatusMessage(t('users.userDeleted'), 'success', 5000);

      // Refresh users list
      refetchUsers();
    },
    onError: (error) => {
      console.error('Error deleting user:', error);
      showStatusMessage(t('users.userDeleteError', { message: error.message }), 'error', 8000);
    }
  });

  // Generate API key mutation
  const generateApiKeyMutation = useMutation({
    mutationFn: async (userId) => {
      return await fetchJSON(`/api/auth/users/${userId}/api-key`, {
        method: 'POST',
        headers: getAuthHeaders(),
        timeout: 20000, // 20 second timeout for key generation
        retries: 1,     // Retry once
        retryDelay: 2000 // 2 seconds between retries
      });
    },
    onMutate: () => {
      // Show loading state
      setApiKey(t('users.generatingApiKey'));
    },
    onSuccess: (data) => {
      // Set the API key and ensure the modal stays open
      setApiKey(data.api_key);
      showStatusMessage(t('users.apiKeyGenerated'), 'success');

      // Refresh users list without affecting the modal
      // We'll use a separate function to avoid closing the modal
      setTimeout(() => {
        refetchUsers();
      }, 100);
    },
    onError: (error) => {
      console.error('Error generating API key:', error);
      setApiKey('');
      showStatusMessage(t('users.apiKeyGenerateError', { message: error.message }), 'error');
    }
  });

  const clearLoginLockoutMutation = useMutation({
    mutationFn: async (userId) => {
      return await fetchJSON(`/api/auth/users/${userId}/login-lockout/clear`, {
        method: 'POST',
        headers: getAuthHeaders(),
        timeout: 15000,
        retries: 1,
        retryDelay: 1000
      });
    },
    onSuccess: (data) => {
      showStatusMessage(data?.message || t('users.loginLockoutCleared'), 'success', 5000);
      refetchUsers();
    },
    onError: (error) => {
      console.error('Error clearing login lockout:', error);
      showStatusMessage(t('users.loginLockoutClearError', { message: error.message }), 'error', 8000);
    }
  });

  const { mutate: addUserMutate } = addUserMutation;

  /**
   * Handle form submission for adding a user
   * @param {Event} e - Form submit event
   */
  const handleAddUser = useCallback((e) => {
    if (e) e.preventDefault();

    console.log('Adding user:', formData.username);
    const allowedTags = formData.allowed_tags?.trim();
    const userData = {
      ...formData,
      allowed_tags: allowedTags || (Number(formData.role) === 0 ? null : ''),
      allowed_login_cidrs: formData.allowed_login_cidrs?.trim() || null
    };
    addUserMutate(userData);
  }, [formData, addUserMutate]);

  /**
   * Handle form submission for editing a user
   * @param {Event} e - Form submit event
   */
  const handleEditUser = useCallback((e) => {
    if (e) e.preventDefault();

    console.log('Editing user:', selectedUser.id, selectedUser.username);
    const allowedTags = formData.allowed_tags?.trim();
    const userData = {
      ...formData,
      allowed_tags: allowedTags || (Number(formData.role) === 0 ? null : ''),
      allowed_login_cidrs: formData.allowed_login_cidrs?.trim() || null
    };
    editUserMutation.mutate({
      userId: selectedUser.id,
      userData
    });
  }, [selectedUser, formData, editUserMutation]);

  /**
   * Handle user deletion
   */
  const handleDeleteUser = useCallback(() => {
    console.log('Deleting user:', selectedUser.id, selectedUser.username);
    deleteUserMutation.mutate(selectedUser.id);
  }, [selectedUser, deleteUserMutation]);

  /**
   * Handle generating a new API key for a user
   */
  const handleGenerateApiKey = useCallback(() => {
    console.log('Generating API key for user:', selectedUser.id, selectedUser.username);
    generateApiKeyMutation.mutate(selectedUser.id);
  }, [selectedUser, generateApiKeyMutation]);

  const handleClearLoginLockout = useCallback(() => {
    if (!selectedUser?.id) return;

    console.log('Clearing login lockout for user:', selectedUser.id, selectedUser.username);
    clearLoginLockoutMutation.mutate(selectedUser.id);
  }, [selectedUser, clearLoginLockoutMutation]);

  /**
   * Copy API key to clipboard
   */
  const copyApiKey = useCallback(() => {
    navigator.clipboard.writeText(apiKey)
      .then(() => {
        showStatusMessage(t('users.apiKeyCopied'), 'success');
      })
      .catch((err) => {
        console.error('Error copying API key:', err);
        showStatusMessage(t('users.apiKeyCopyError'), 'error');
      });
  }, [apiKey]);

  /**
   * Open the edit modal for a user
   * @param {Object} user - User to edit
   */
  const openEditModal = useCallback((user) => {
    setSelectedUser(user);
    setFormData({
      username: user.username,
      password: '', // Don't include the password in the form
      email: user.email || '',
      role: user.role,
      is_active: user.is_active,
      password_change_locked: user.password_change_locked || false,
      // null from API means unrestricted; convert to '' for form controls
      allowed_tags: user.allowed_tags || '',
      allowed_login_cidrs: user.allowed_login_cidrs || ''
    });
    setActiveModal('edit');
  }, []);

  /**
   * Open the delete modal for a user
   * @param {Object} user - User to delete
   */
  const openDeleteModal = useCallback((user) => {
    setSelectedUser(user);
    setActiveModal('delete');
  }, []);

  /**
   * Open the API key modal for a user
   * @param {Object} user - User to generate API key for
   */
  const openApiKeyModal = useCallback((user) => {
    setSelectedUser(user);
    setApiKey('');
    setActiveModal('apiKey');
  }, []);

  /**
   * Open the TOTP MFA modal for a user
   * @param {Object} user - User to configure TOTP for
   */
  const openTotpModal = useCallback((user) => {
    setSelectedUser(user);
    setActiveModal('totp');
  }, []);

  /**
   * Close any open modal
   */
  const closeModal = useCallback(() => {
    setActiveModal(null);
  }, []);

  // Render loading state
  if (loading && users.length === 0) {
    return (
      <div className="flex justify-center items-center p-8">
        <div className="w-12 h-12 border-4 border-info border-t-transparent rounded-full animate-spin"></div>
        <span className="sr-only">{t('common.loading')}</span>
      </div>
    );
  }

  // Helper to check if error is auth-related
  const isAuthError = error && (error.status === 401 || error.status === 403);
  const isForbiddenError = error && error.status === 403;
  const isUnauthorizedError = error && error.status === 401;

  // Render error state for auth issues
  if (isAuthError && users.length === 0) {
    return (
      <div>
        {renderPageHeader()}

        <div className={`border px-4 py-3 rounded relative mb-4 ${isForbiddenError ? 'bg-warning-muted border-warning text-warning-muted-foreground' : 'bg-danger-muted border-danger text-danger-muted-foreground'}`}>
          <h4 className="font-bold mb-2">
              {isForbiddenError ? t('users.accessDenied') : t('auth.authenticationRequired')}
          </h4>
          <p>
            {isForbiddenError
              ? t('users.accessDeniedDescription')
              : t('auth.sessionExpiredLoginAgain')}
          </p>
          {isUnauthorizedError && (
            <button
              className="btn btn-primary mt-3"
              onClick={() => window.location.href = '/login.html'}
            >
              {t('auth.goToLogin')}
            </button>
          )}
        </div>
      </div>
    );
  }

  // Render generic error state
  if (error && users.length === 0) {
    return (
      <div>
        {renderPageHeader(
          <button
            className="btn btn-primary min-h-10"
            onClick={() => refetchUsers()}
          >
            {t('common.retry')}
          </button>
        )}

        <div className="bg-danger-muted border border-danger text-danger-muted-foreground px-4 py-3 rounded relative mb-4">
          <h4 className="font-bold mb-2">{t('users.errorLoadingUsers')}</h4>
          <p>{error.message || t('users.errorLoadingUsersDescription')}</p>
        </div>
      </div>
    );
  }

  // Render empty state
  if (users.length === 0 && !loading) {
    return (
      <div>
        {renderPageHeader(
          <button
            className="btn btn-primary min-h-10"
            onClick={handleAddUserClick}
          >
            {t('users.addUser')}
          </button>
        )}

        <div className="badge-info border px-4 py-3 rounded relative mb-4">
          <h4 className="font-bold mb-2">{t('users.noUsersFound')}</h4>
          <p>{t('users.noUsersDescription')}</p>
        </div>
        {activeModal === 'add' && (
          <AddUserModal
            formData={formData}
            handleInputChange={handleInputChange}
            handleAddUser={handleAddUser}
            userGroups={userGroups}
            onClose={closeModal}
          />
        )}
      </div>
    );
  }

  // Render users table with modals
  return (
    <div>
      {renderPageHeader(
        <button
          className="btn btn-primary min-h-10"
          onClick={handleAddUserClick}
        >
          {t('users.addUser')}
        </button>
      )}

      <UserGroupsPanel
        groups={userGroups}
        totalUsers={users.length}
        activeUserCount={activeUserCount}
        adminUserCount={adminUserCount}
        selectedGroup={selectedUserGroup}
        onSelectGroup={setSelectedUserGroup}
      />

      <UsersTable
        users={filteredUsers}
        onEdit={openEditModal}
        onDelete={openDeleteModal}
        onApiKey={openApiKeyModal}
        onMfa={openTotpModal}
      />

      {activeModal === 'add' && (
        <AddUserModal
          formData={formData}
          handleInputChange={handleInputChange}
          handleAddUser={handleAddUser}
          userGroups={userGroups}
          onClose={closeModal}
        />
      )}

      {activeModal === 'edit' && (
        <EditUserModal
          currentUser={selectedUser}
          formData={formData}
          handleInputChange={handleInputChange}
          handleEditUser={handleEditUser}
          handleClearLoginLockout={handleClearLoginLockout}
          isClearingLoginLockout={clearLoginLockoutMutation.isPending}
          onClose={closeModal}
        />
      )}

      {activeModal === 'delete' && (
        <DeleteUserModal
          currentUser={selectedUser}
          handleDeleteUser={handleDeleteUser}
          onClose={closeModal}
        />
      )}

      {activeModal === 'apiKey' && (
        <ApiKeyModal
          currentUser={selectedUser}
          newApiKey={apiKey}
          handleGenerateApiKey={handleGenerateApiKey}
          copyApiKey={copyApiKey}
          onClose={closeModal}
        />
      )}

      {activeModal === 'totp' && (
        <TotpSetupModal
          user={selectedUser}
          onClose={closeModal}
          onSuccess={refetchUsers}
          getAuthHeaders={getAuthHeaders}
        />
      )}
    </div>
  );
}
