import { randomBytes } from 'crypto';

/** 8 random bytes in base64url: 11 characters, not guessable. */
export function generatePublicId(): string {
  return randomBytes(8).toString('base64url');
}
