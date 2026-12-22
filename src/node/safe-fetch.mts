/* oxlint-disable no-await-in-loop -- redirects must validate and fetch each hop sequentially */
import type { Dispatcher, Response as UndiciResponse } from "undici";
import { fetch as undiciFetch } from "undici/index.js";
import { validateUrl } from "./validate-url.mjs";
import { createPinnedDispatcher } from "./pinned-dispatcher.mjs";
import { UnsafeUrlError } from "./errors.mjs";
import { checkStripHeaders, headersForRedirect } from "./redirect-headers.mjs";
import {
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_TIMEOUT_MS,
  checkFetchLimits,
  dispatcherLimits,
  startDeadline,
  type FetchLimits,
} from "./fetch-limits.mjs";
import type { BlockedHostnamePolicy, ResolvedSafeAddress } from "../core/index.mjs";
import type { AllowedProtocol, ValidateUrlOptions } from "./validate-url.mjs";

export interface SafeFetchOptions extends Omit<RequestInit, "signal"> {
  blockedHostnames?: BlockedHostnamePolicy;
  allowedProtocols?: readonly AllowedProtocol[];
  maxRedirects?: number;
  /** Extra request headers to drop when a redirect goes to another origin. */
  crossOriginStripHeaders?: readonly string[];
  timeoutMs?: number;
  maxResponseBytes?: number;
  signal?: AbortSignal;
}

const DEFAULT_MAX_REDIRECTS = 10;
const DEFAULT_ALLOWED_PROTOCOLS: readonly AllowedProtocol[] = ["http:", "https:"];
const HTTP_PROTOCOLS = new Set<AllowedProtocol>(DEFAULT_ALLOWED_PROTOCOLS);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

type NonEmptyAddresses = [ResolvedSafeAddress, ...ResolvedSafeAddress[]];

function hasResolvedAddress(
  addresses: ResolvedSafeAddress[] | undefined,
): addresses is NonEmptyAddresses {
  return addresses !== undefined && addresses.length > 0;
}

function closeDispatcher(dispatcher: Dispatcher | undefined): void {
  // v8 ignore next
  dispatcher?.close().catch(() => {});
}

function getRedirectUrl(response: UndiciResponse, currentUrl: string): URL {
  const location = response.headers.get("location");
  if (!location)
    throw new UnsafeUrlError(
      currentUrl,
      "redirect response missing Location header",
      "invalid_redirect",
    );
  const redirectUrl = URL.parse(location, currentUrl);
  if (redirectUrl === null) {
    throw new UnsafeUrlError(currentUrl, "invalid redirect URL", "invalid_redirect");
  }
  return redirectUrl;
}

function parseInitialUrl(initialUrl: string | URL): URL {
  if (initialUrl instanceof URL) return new URL(initialUrl.href);
  const url = URL.parse(initialUrl);
  if (url === null) throw new UnsafeUrlError(initialUrl, "invalid URL", "invalid_url");
  return url;
}

export async function safeFetch(
  initialUrl: string | URL,
  options?: SafeFetchOptions,
): Promise<UndiciResponse> {
  const {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
    signal,
    ...rest
  } = options ?? {};
  const limits = { timeoutMs, maxResponseBytes };
  checkFetchLimits(limits);
  const deadline = startDeadline(timeoutMs, signal);
  try {
    return await fetchFollowingRedirects(initialUrl, rest, limits, deadline.signal);
  } finally {
    deadline.clear();
  }
}

async function fetchFollowingRedirects(
  initialUrl: string | URL,
  options: Omit<SafeFetchOptions, "timeoutMs" | "maxResponseBytes" | "signal">,
  limits: FetchLimits,
  signal: AbortSignal | undefined,
): Promise<UndiciResponse> {
  const {
    blockedHostnames,
    allowedProtocols = DEFAULT_ALLOWED_PROTOCOLS,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    crossOriginStripHeaders = [],
    ...fetchInit
  } = options;
  checkStripHeaders(crossOriginStripHeaders);
  let currentFetchInit = fetchInit;
  let currentUrl = parseInitialUrl(initialUrl);

  for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount += 1) {
    if (
      !HTTP_PROTOCOLS.has(currentUrl.protocol as AllowedProtocol) ||
      !allowedProtocols.includes(currentUrl.protocol as AllowedProtocol)
    ) {
      throw new UnsafeUrlError(
        currentUrl.href,
        `protocol not allowed: ${currentUrl.protocol}`,
        "protocol_not_allowed",
      );
    }

    const validateOptions: ValidateUrlOptions = {};
    if (blockedHostnames !== undefined) validateOptions.blockedHostnames = blockedHostnames;
    if (allowedProtocols !== DEFAULT_ALLOWED_PROTOCOLS) {
      validateOptions.allowedProtocols = allowedProtocols;
    }
    if (signal !== undefined) validateOptions.signal = signal;
    // timeoutMs: Infinity with no signal means no limit, so keep validateUrl's default off.
    else validateOptions.timeoutMs = Number.POSITIVE_INFINITY;
    const resolvedAddresses: ResolvedSafeAddress[] = await validateUrl(
      currentUrl.href,
      validateOptions,
    );

    // v8 ignore next 3 -- validateUrl never returns an empty array (throws DNS_NULL_ROUTE instead)
    const dispatcher = hasResolvedAddress(resolvedAddresses)
      ? createPinnedDispatcher(resolvedAddresses, dispatcherLimits(limits))
      : undefined;

    try {
      const response = await undiciFetch(currentUrl.href, {
        ...currentFetchInit,
        dispatcher,
        redirect: "manual",
        signal,
      } as Parameters<typeof undiciFetch>[1]);

      if (!REDIRECT_STATUSES.has(response.status)) {
        closeDispatcher(dispatcher);
        return response;
      }

      if (redirectCount === maxRedirects) {
        // v8 ignore next
        response.body?.cancel().catch(() => {});
        closeDispatcher(dispatcher);
        throw new UnsafeUrlError(
          currentUrl.href,
          `too many redirects (max: ${maxRedirects})`,
          "too_many_redirects",
        );
      }

      // v8 ignore next
      response.body?.cancel().catch(() => {});
      const nextUrl = getRedirectUrl(response, currentUrl.href);

      // Adjust method and body for redirects (fetch spec: 301/302 POST -> GET, 303 non-GET/HEAD -> GET)
      const currentMethod = (currentFetchInit.method ?? "GET").toUpperCase();
      let isMethodChanged = false;
      if (
        (response.status === 303 && currentMethod !== "GET" && currentMethod !== "HEAD") ||
        ((response.status === 301 || response.status === 302) && currentMethod === "POST")
      ) {
        isMethodChanged = true;
        currentFetchInit = { ...currentFetchInit, method: "GET" };
        delete currentFetchInit.body;
      }

      // Strip credential headers on cross-origin redirect, and body headers if the method changed
      const headers = headersForRedirect(currentFetchInit.headers, {
        crossOrigin: nextUrl.origin !== currentUrl.origin,
        methodChanged: isMethodChanged,
        crossOriginStripHeaders,
      });
      if (headers !== undefined) {
        currentFetchInit = { ...currentFetchInit, headers: headers as HeadersInit };
      }

      closeDispatcher(dispatcher);
      currentUrl = nextUrl;
    } catch (error) {
      closeDispatcher(dispatcher);
      throw error;
    }
  }

  throw new UnsafeUrlError(
    currentUrl.href,
    `too many redirects (max: ${maxRedirects})`,
    "too_many_redirects",
  );
}
