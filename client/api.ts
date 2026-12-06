import { t } from "../shared/i18n";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T = any>(
  path: string,
  opts: { method?: string; body?: unknown; signal?: AbortSignal; cache?: RequestCache } = {},
): Promise<T> {
  const method = opts.method ?? (opts.body !== undefined ? "POST" : "GET");
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: opts.body !== undefined ? { "Content-Type": "application/json" } : {},
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: "same-origin",
      signal: opts.signal,
      cache: opts.cache,
    });
  } catch {
    throw new ApiError(0, t("api.networkError"));
  }
  let data: any;
  try {
    data = await res.json();
  } catch {
    // 非 JSON 响应
  }
  if (!res.ok) throw new ApiError(res.status, data?.error ?? t("api.requestFailed", { status: res.status }));
  if (data === undefined) throw new ApiError(res.status, t("api.invalidResponse"));
  return data as T;
}

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
