import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_BYTES = 1024;
export const PASSWORD_IP_LIMIT = 5;
export const PASSWORD_GLOBAL_LIMIT = 15;
export const PASSWORD_LOCKOUT_SECONDS = 15 * 60;

// OWASP Password Storage Cheat Sheet minimum for scrypt at N=2^15, r=8 is p=3.
const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 3;
const SCRYPT_KEYLEN = 32;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

// Constant dummy record so verification does the same work when no password is set.
const DUMMY_SALT = "AAAAAAAAAAAAAAAAAAAAAA";
const DUMMY_HASH = Buffer.alloc(SCRYPT_KEYLEN);

type StoredPassword = {
  alg: "scrypt";
  n: number;
  r: number;
  p: number;
  salt: string;
  hash: string;
};

function deriveScrypt(password: string, salt: string, n: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, SCRYPT_KEYLEN, { N: n, r, p, maxmem: SCRYPT_MAXMEM }, (error, derived) => {
      if (error) reject(error);
      else resolve(derived);
    });
  });
}

export function normalizePassword(value: string): string {
  return value.normalize("NFC");
}

export function validatePassword(value: unknown): string | null {
  if (typeof value !== "string") return "Enter a password.";
  const normalized = normalizePassword(value);
  if ([...normalized].length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (Buffer.byteLength(normalized, "utf8") > MAX_PASSWORD_BYTES) {
    return "Password is too long.";
  }
  return null;
}

export async function hashPassword(password: string): Promise<string> {
  const normalized = normalizePassword(password);
  const salt = randomBytes(16).toString("base64url");
  const derived = await deriveScrypt(normalized, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P);
  const record: StoredPassword = {
    alg: "scrypt",
    n: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    salt,
    hash: derived.toString("base64url"),
  };
  return JSON.stringify(record);
}

function parseStoredPassword(stored: string | null): { record: StoredPassword; hashBuf: Buffer } | null {
  if (!stored) return null;
  try {
    const parsed = JSON.parse(stored) as Partial<StoredPassword>;
    if (
      parsed.alg !== "scrypt"
      || typeof parsed.salt !== "string" || parsed.salt.length < 16
      || typeof parsed.hash !== "string"
      || !Number.isInteger(parsed.n) || parsed.n! < 16384 || parsed.n! > SCRYPT_N
      || !Number.isInteger(parsed.r) || parsed.r! < 1 || parsed.r! > SCRYPT_R
      || !Number.isInteger(parsed.p) || parsed.p! < 1 || parsed.p! > 4
    ) return null;
    const hashBuf = Buffer.from(parsed.hash, "base64url");
    if (hashBuf.length !== SCRYPT_KEYLEN) return null;
    return { record: parsed as StoredPassword, hashBuf };
  } catch {
    return null;
  }
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const normalized = normalizePassword(password);
  const parsed = parseStoredPassword(stored);
  if (!parsed) {
    const dummy = await deriveScrypt(normalized, DUMMY_SALT, SCRYPT_N, SCRYPT_R, SCRYPT_P);
    timingSafeEqual(dummy, DUMMY_HASH);
    return false;
  }
  const { record, hashBuf } = parsed;
  const derived = await deriveScrypt(normalized, record.salt, record.n, record.r, record.p);
  return derived.length === hashBuf.length && timingSafeEqual(derived, hashBuf);
}
