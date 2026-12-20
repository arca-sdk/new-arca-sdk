/** Also covers stores on custom domains, where the /store/$slug prefix is absent. */
export function redactPrivate(value: string): string {
  return value
    .replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/g, "[credential]")
    .replace(/(\/(?:order|product|table|store)\/)[^/?#\s"']+/gi, "$1[id]")
    .replace(/[?#][^\s"']+/g, "[redacted]")
    .replace(/\b(?:Bearer|Basic)\s+[\w.+/=-]+/gi, "[credential]")
    .replace(
      /\b(?:token|sign|access[_-]?token|password|secret)["']?\s*[:=]\s*["']?[^\s"',}]+/gi,
      "[credential]",
    )
    .replace(/\b(?:APP_USR-|sk_(?:test|live)_)[\w-]+/g, "[credential]")
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]+/gi, "[email]")
    .replace(/\b\d(?:[ .-]?\d){7,}\b/g, "[number]");
}

/** URLs and tokens may also appear in an exception's message or nested context. */
export function redactDeep<T>(value: T, depth = 0): T {
  if (typeof value === "string") return redactPrivate(value) as T;
  if (!value || typeof value !== "object") return value;
  if (depth > 12) return "[nested]" as T;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, depth + 1)) as T;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      /^(?:token|sign|secret|password|authorization|accessToken|privateKeyPem|certificatePem)$/i.test(
        key,
      )
        ? "[credential]"
        : redactDeep(entry, depth + 1),
    ]),
  ) as T;
}
