/**
 * Only allow a same-site relative path after sign-in. Keeps the console's
 * host-rewrite login on `/console` without turning `next` into an open redirect.
 */
export function safeNext(
  raw: FormDataEntryValue | string | null,
  fallback = "/dashboard"
): string {
  const value = String(raw ?? "");
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    /%5c/i.test(value) ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    return fallback;
  }
  return value;
}
