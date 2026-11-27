export const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers['x-csrf-token']",
  "res.headers['set-cookie']",
  "*.password",
  "*.secret",
  "*.token",
  "*.apiKey",
  "*.accessKeyId",
  "*.secretAccessKey",
  "*.encryptedCredentials",
  "*.DATABASE_URL",
  "*.S3_SECRET_ACCESS_KEY",
  "*.IMAGE_RELAY_API_KEY",
  "*.CREDENTIAL_MASTER_KEYS",
] as const;

const URL_CREDENTIALS_RE = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^:@/\s]+):([^@/\s]+)@/g;
const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi;

/**
 * Strip embedded URL passwords and Bearer tokens from error text before logging or returning diagnostics.
 */
export function sanitizeErrorMessage(error: unknown, maxLength = 240): string {
  const raw =
    error instanceof Error
      ? error.message || error.name
      : typeof error === "string"
        ? error
        : "Unknown error";

  const sanitized = raw
    .replace(URL_CREDENTIALS_RE, "$1[REDACTED]:[REDACTED]@")
    .replace(BEARER_RE, "$1[REDACTED]")
    .replace(/\s+/g, " ")
    .trim();

  if (sanitized.length <= maxLength) {
    return sanitized;
  }
  return `${sanitized.slice(0, maxLength - 3)}...`;
}
