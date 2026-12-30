/**
 * How the browser calls our own routes that write or cost money. Sends the
 * connected wallet along, so the server can refuse when it differs from the one
 * that signed in (see requireUser in apiGuard.ts).
 */
export function apiWrite(
  path: string,
  wallet: string | undefined,
  body: FormData | object,
  method: 'POST' | 'PATCH' = 'POST'
): Promise<Response> {
  const isForm = body instanceof FormData;
  return fetch(path, {
    method,
    credentials: 'include',
    headers: {
      ...(wallet ? { 'X-Wallet-Address': wallet } : {}),
      ...(isForm ? {} : { 'Content-Type': 'application/json' }),
    },
    body: isForm ? body : JSON.stringify(body),
  });
}

/** An error whose message came from our API and is fit to show to the user. */
export class ApiError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

/** Parsed JSON on success, ApiError otherwise. */
export async function readJson<T>(res: Response, fallback: string): Promise<T> {
  const data = await res.json().catch(() => null);
  if (!res.ok || data === null) throw new ApiError(data?.error || fallback, data?.code);
  return data as T;
}
