/**
 * Validate the required first-login password change before sending it.
 * The server enforces the same rules; this only gives immediate feedback.
 * @returns {string|null} An error key under passwordChangeRequired.error, or null.
 */
export function validateForcedPasswordChange(currentPassword, newPassword, confirmation) {
  if (!currentPassword) return 'currentRequired';
  if (newPassword === 'admin') return 'defaultPassword';
  if (newPassword.length < 8) return 'tooShort';
  if (newPassword !== confirmation) return 'mismatch';
  return null;
}
