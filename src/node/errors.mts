import { sanitizeUrl } from "../core/index.mjs";

/** Why a URL was rejected. Stable across releases, unlike `reason`, which is for people. */
export type UnsafeUrlErrorCode =
  | "invalid_url"
  | "protocol_not_allowed"
  | "hostname_not_allowed"
  | "private_address"
  | "invalid_resolved_address"
  | "invalid_redirect"
  | "too_many_redirects";

export class UnsafeUrlError extends Error {
  readonly rawUrl: string;
  readonly reason: string;
  /** Always set when ssrf-guard throws; undefined only for an error constructed without one. */
  readonly code: UnsafeUrlErrorCode | undefined;

  constructor(rawUrl: string, reason: string, code?: UnsafeUrlErrorCode) {
    const safeUrl = sanitizeUrl(rawUrl);
    super(`Unsafe URL: ${reason} (${safeUrl})`);
    this.name = "UnsafeUrlError";
    this.rawUrl = safeUrl;
    this.reason = reason;
    this.code = code;
  }
}
