/// <reference types="vite/client" />
import * as Sentry from "@sentry/react";

const SENSITIVE_KEY_MARKERS = [
  "authorization",
  "cookie",
  "password",
  "passwd",
  "secret",
  "token",
  "api_key",
  "apikey",
  "session",
];

const SENSITIVE_QUERY_RE = /((?:access_|refresh_|media_)?token|password|secret|key)=[^&\s]+/gi;

function isSensitiveKey(key: string): boolean {
  const lowered = key.toLowerCase();
  return SENSITIVE_KEY_MARKERS.some((m) => lowered.includes(m));
}

function scrubValue(val: unknown, depth = 0): unknown {
  if (depth > 8 || val === null || val === undefined) return val;
  if (typeof val === "string") {
    return val.replace(SENSITIVE_QUERY_RE, "$1=[Filtered]");
  }
  if (Array.isArray(val)) {
    return val.map((item) => scrubValue(item, depth + 1));
  }
  if (typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = isSensitiveKey(k) ? "[Filtered]" : scrubValue(v, depth + 1);
    }
    return out;
  }
  return val;
}

export function initFrontendSentry(): void {
  const dsn = (import.meta.env.VITE_SENTRY_DSN as string | undefined)?.trim();
  if (!dsn) return;

  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    tracesSampleRate: 0.1,
    // No session replay integration registered; PII and credentials stripped in beforeSend/beforeBreadcrumb
    beforeSend(event) {
      if (event.request) {
        delete event.request.cookies;
        if (event.request.headers) {
          event.request.headers = scrubValue(event.request.headers) as Record<string, string>;
        }
        if (event.request.data) {
          event.request.data = scrubValue(event.request.data);
        }
        if (typeof event.request.query_string === "string") {
          event.request.query_string = event.request.query_string.replace(
            SENSITIVE_QUERY_RE,
            "$1=[Filtered]"
          );
        }
        if (typeof event.request.url === "string") {
          event.request.url = event.request.url.replace(SENSITIVE_QUERY_RE, "$1=[Filtered]");
        }
      }
      if (event.extra) {
        event.extra = scrubValue(event.extra) as Record<string, unknown>;
      }
      if (event.user) {
        delete event.user.email;
        delete event.user.username;
        delete event.user.ip_address;
      }
      if (event.breadcrumbs) {
        event.breadcrumbs = event.breadcrumbs.map((b) => ({
          ...b,
          message: typeof b.message === "string" ? (scrubValue(b.message) as string) : b.message,
          data: b.data ? (scrubValue(b.data) as Record<string, unknown>) : b.data,
        }));
      }
      return event;
    },
    beforeBreadcrumb(breadcrumb) {
      if (breadcrumb.data) {
        breadcrumb.data = scrubValue(breadcrumb.data) as Record<string, unknown>;
      }
      if (typeof breadcrumb.message === "string") {
        breadcrumb.message = scrubValue(breadcrumb.message) as string;
      }
      return breadcrumb;
    },
  });
}
