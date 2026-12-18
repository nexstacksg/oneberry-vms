// One GiB is 2^30 bytes, so every byte count has an exact decimal
// representation with at most 30 fractional digits.
const gib = 1n << 30n;

export function formatQuotaGiB(bytes = '0') {
  const value = BigInt(bytes);
  const fraction = ((value % gib) * 5n ** 30n).toString().padStart(30, '0').replace(/0+$/, '');
  return String(value / gib) + (fraction ? '.' + fraction : '');
}

// Invalid input is sent as null so the server rejects the whole update.
export function quotaBytes(input) {
  const match = /^(\d+)(?:\.(\d{1,30}))?$/.exec(String(input));
  if (!match || match[1].length > 11) return null;
  const fraction = match[2] || '';
  const numerator = BigInt(match[1] + fraction) * gib;
  const denominator = 10n ** BigInt(fraction.length);
  if (numerator % denominator || numerator / denominator >= 1n << 64n) return null;
  return String(numerator / denominator);
}
