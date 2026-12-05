const DAY = 86_400_000;

function hasErrorMessage(error: unknown, pattern: RegExp): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (pattern.test(cause.message)) return true;
  }
  return false;
}

export function d1Limit(error: unknown) {
  if (hasErrorMessage(error, /exceeded D1's free tier daily row (read|write) limit/i)) return "daily";
  if (hasErrorMessage(error, /exceeded D1's maximum account storage limit|exceeded maximum DB size/i)) return "storage";
  return null;
}

export function nextD1Day(now: number) {
  return (Math.floor(now / DAY) + 1) * DAY;
}

export function usernameConflict(error: unknown) {
  return hasErrorMessage(error, /UNIQUE constraint failed: users\.username_key\b/i);
}
