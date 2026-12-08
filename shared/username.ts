export const USERNAME_LENGTH = { min: 2, max: 16 } as const;

const INVALID_USERNAME_CHAR = /[^\p{Script=Han}A-Za-z0-9_]/u;

export function normalizeUsername(username: string): string {
  return username.normalize("NFC").trim();
}

export function getUsernameIssue(username: string) {
  if (!username) return "empty";
  if (username.length > USERNAME_LENGTH.max * 2) return "tooLong";
  const length = Array.from(username).length;
  if (length > USERNAME_LENGTH.max) return "tooLong";
  if (INVALID_USERNAME_CHAR.test(username)) return "invalidCharacter";
  if (length < USERNAME_LENGTH.min) return "tooShort";
  return null;
}
