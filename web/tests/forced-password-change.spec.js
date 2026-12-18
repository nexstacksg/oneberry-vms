import { validateForcedPasswordChange } from '../js/components/preact/forcedPasswordChange.js';

describe('validateForcedPasswordChange', () => {
  it('requires the current password', () => {
    expect(validateForcedPasswordChange('', 'longenough', 'longenough')).toBe('currentRequired');
  });

  it('rejects the default password', () => {
    expect(validateForcedPasswordChange('admin', 'admin', 'admin')).toBe('defaultPassword');
  });

  it('requires at least 8 characters', () => {
    expect(validateForcedPasswordChange('admin', 'short12', 'short12')).toBe('tooShort');
  });

  it('requires a matching confirmation', () => {
    expect(validateForcedPasswordChange('admin', 'longenough', 'different')).toBe('mismatch');
  });

  it('accepts a valid change', () => {
    expect(validateForcedPasswordChange('admin', 'longenough', 'longenough')).toBeNull();
  });
});
