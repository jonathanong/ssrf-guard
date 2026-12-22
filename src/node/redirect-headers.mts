import { Headers } from "undici/index.js";

// Security: credential headers always stripped on cross-origin redirects
const SENSITIVE_HEADERS = ["authorization", "cookie", "cookie2", "proxy-authorization"] as const;
const REQUEST_BODY_HEADERS = [
  "content-disposition",
  "content-encoding",
  "content-language",
  "content-length",
  "content-location",
  "content-md5",
  "content-range",
  "content-type",
  "transfer-encoding",
] as const;

/** Throws TypeError now, rather than at the first cross-origin redirect, for an invalid header name. */
export function checkStripHeaders(names: readonly string[]): void {
  const headers = new Headers();
  for (const name of names) headers.delete(name);
}

export interface RedirectHeaderChange {
  crossOrigin: boolean;
  methodChanged: boolean;
  crossOriginStripHeaders: readonly string[];
}

/** Returns the headers for the next hop, or undefined when they are unchanged. */
export function headersForRedirect(
  init: HeadersInit | undefined,
  change: RedirectHeaderChange,
): Headers | undefined {
  if (init === undefined || !(change.crossOrigin || change.methodChanged)) return undefined;
  const headers = new Headers(init as ConstructorParameters<typeof Headers>[0]);
  if (change.crossOrigin) {
    for (const name of SENSITIVE_HEADERS) headers.delete(name);
    for (const name of change.crossOriginStripHeaders) headers.delete(name);
  }
  if (change.methodChanged) {
    for (const name of REQUEST_BODY_HEADERS) headers.delete(name);
  }
  return headers;
}
