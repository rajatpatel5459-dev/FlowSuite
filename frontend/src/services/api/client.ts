export interface ApiList<T> {
  items: T[]
  page: number
  pageSize: number
  total: number
}

interface ApiErrorResponse {
  error?: { code?: string; message?: string }
}

export async function apiRequest<T>(
  path: string,
  accessToken?: string,
  options: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown } = {},
): Promise<T> {
  const headers = new Headers()
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`)
  if (options.body !== undefined) headers.set('Content-Type', 'application/json')
  const response = await fetch(`/api${path}`, {
    method: options.method ?? 'GET',
    headers,
    credentials: 'include',
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  })

  if (response.status === 204) return undefined as T
  const text = await response.text()
  let payload: unknown
  try {
    payload = text ? JSON.parse(text) : null
  } catch {
    throw new Error(`The server returned an invalid response (${response.status}).`)
  }
  if (!response.ok) {
    const error = payload as ApiErrorResponse
    throw new Error(error.error?.message ?? `Request failed (${response.status}).`)
  }
  return payload as T
}
