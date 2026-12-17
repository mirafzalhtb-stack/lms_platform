import axios, { AxiosError, type InternalAxiosRequestConfig } from "axios";
import i18n from "../core/i18n";

export const apiClient = axios.create({
  baseURL: "/api/v1",
  headers: { "Content-Type": "application/json" },
});

apiClient.interceptors.request.use((config) => {
  const token = localStorage.getItem("lms_access_token");
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  config.headers["Accept-Language"] = i18n.language || "uz";
  return config;
});

let isRefreshing = false;
let pendingQueue: Array<(token: string | null) => void> = [];

function resolvePending(token: string | null) {
  pendingQueue.forEach((cb) => cb(token));
  pendingQueue = [];
}

apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const original = error.config as (InternalAxiosRequestConfig & { _retry?: boolean }) | undefined;
    if (
      error.response?.status === 401 &&
      original &&
      !original._retry &&
      !original.url?.includes("/auth/login") &&
      !original.url?.includes("/auth/refresh")
    ) {
      const refreshToken = localStorage.getItem("lms_refresh_token");
      if (!refreshToken) return Promise.reject(error);

      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          pendingQueue.push((newToken) => {
            if (!newToken) return reject(error);
            original.headers.Authorization = `Bearer ${newToken}`;
            resolve(apiClient(original));
          });
        });
      }

      original._retry = true;
      isRefreshing = true;
      try {
        const { data } = await axios.post<{ access_token: string; refresh_token: string }>(
          "/api/v1/auth/refresh",
          { refresh_token: refreshToken }
        );
        localStorage.setItem("lms_access_token", data.access_token);
        localStorage.setItem("lms_refresh_token", data.refresh_token);
        resolvePending(data.access_token);
        original.headers.Authorization = `Bearer ${data.access_token}`;
        return apiClient(original);
      } catch (refreshErr) {
        resolvePending(null);
        localStorage.removeItem("lms_access_token");
        localStorage.removeItem("lms_refresh_token");
        window.location.href = "/login";
        return Promise.reject(refreshErr);
      } finally {
        isRefreshing = false;
      }
    }
    return Promise.reject(error);
  }
);

export function getApiErrorMessage(err: unknown, fallback?: string): string {
  const defaultFallback = fallback || i18n.t("errors:UNKNOWN");
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as
      | { code?: unknown; message?: unknown; detail?: unknown }
      | undefined;

    // 1. Prefer stable backend error code -> translate via errors namespace
    const topCode = typeof data?.code === "string" ? data.code : null;
    const nestedCode =
      data?.detail &&
      typeof data.detail === "object" &&
      "code" in data.detail &&
      typeof (data.detail as { code: unknown }).code === "string"
        ? (data.detail as { code: string }).code
        : null;
    const errCode = topCode || nestedCode;
    if (errCode && i18n.exists(`errors:${errCode}`)) {
      return i18n.t(`errors:${errCode}`);
    }

    // 2. Fallback to backend message / detail
    if (typeof data?.message === "string" && data.message.trim()) return data.message;
    if (typeof data?.detail === "string" && data.detail.trim()) return data.detail;
    if (
      data?.detail &&
      typeof data.detail === "object" &&
      "message" in data.detail &&
      typeof (data.detail as { message: unknown }).message === "string"
    ) {
      return (data.detail as { message: string }).message;
    }
  }
  if (err instanceof Error && err.message) return err.message;
  return defaultFallback;
}
