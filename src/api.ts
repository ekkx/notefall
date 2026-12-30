// notefall's own API: where it is, how it is asked and how it says no. Its form: names in lowerCamelCase, spans as "3.5s", errors with a `reason`.

const ADDRESS = (import.meta.env.VITE_API_URL as string | undefined) ?? (import.meta.env.DEV ? '' : 'https://api.notefall.app')

export class ApiError extends Error {
  constructor(
    /** what a program goes by; one this version does not know yet leaves `status` */
    readonly reason: string,
    readonly status: string,
    /** worth asking again after this long (ms); undefined = nothing was said */
    readonly delay?: number,
  ) {
    super(`api: ${reason || status || 'an error'}`)
    this.name = 'ApiError'
  }
}

/** A span as the API writes it ("3.5s"), in ms. */
export function spanMs(s: unknown): number | undefined {
  const m = typeof s === 'string' ? /^(\d+(?:\.\d+)?)s$/.exec(s) : null
  return m ? Number(m[1]) * 1000 : undefined
}

/** The error in `error`, as an answer or a block of one holds it. */
export function apiErrorOf(error: unknown): ApiError {
  const { status, details } = (error ?? {}) as { status?: unknown; details?: unknown }
  const detail = (type: string): Record<string, unknown> | undefined =>
    Array.isArray(details) ? details.find((d) => String(d?.['@type']).endsWith(`/google.rpc.${type}`)) : undefined
  const reason = detail('ErrorInfo')?.reason
  return new ApiError(typeof reason === 'string' ? reason : '', typeof status === 'string' ? status : '', spanMs(detail('RetryInfo')?.retryDelay))
}

/** Asks `method` of the API. Rejects with an `ApiError` when it says no; without a line, as `fetch` does. */
export async function callApi(method: 'computeHandMotion' | 'generateAccessToken', body: object, { token, signal }: { token?: string | null; signal?: AbortSignal } = {}): Promise<Response> {
  const r = await fetch(`${ADDRESS}/v1:${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
    credentials: 'omit',
    signal,
  })
  return unlessNo(r)
}

/** Asks for the resource `name` of the API: no token, no body, so the browser sends nothing ahead of it. Rejects as `callApi` does. */
export async function getApi(name: string, signal?: AbortSignal): Promise<Response> {
  return unlessNo(await fetch(`${ADDRESS}/v1/${name}`, { credentials: 'omit', signal }))
}

async function unlessNo(r: Response): Promise<Response> {
  if (r.ok) return r
  throw apiErrorOf(((await r.json().catch(() => null)) as { error?: unknown } | null)?.error)
}

let opened = false
/** Opens the line to the API while something else is still going on, so that the first request does not wait for it. */
export function openApiLine(): void {
  if (opened || !ADDRESS || typeof document === 'undefined') return
  opened = true
  document.head.append(Object.assign(document.createElement('link'), { rel: 'preconnect', href: ADDRESS, crossOrigin: 'anonymous' }))
}
