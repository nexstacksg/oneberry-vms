import { formatQuotaGiB, quotaBytes } from '../js/utils/recording-quota.js';

test.each(['0', '1', '3221225472', '9007199254740993', '18446744073709551615'])(
  'preserves %s bytes through a GiB form', bytes => {
    expect(quotaBytes(formatQuotaGiB(bytes))).toBe(bytes);
  }
);

test('requires a whole unsigned byte count in range', () => {
  expect(quotaBytes('2.5')).toBe('2684354560');
  for (const value of ['', '-1', '0.1', '1e4', '17179869184']) {
    expect(quotaBytes(value)).toBeNull();
  }
});
