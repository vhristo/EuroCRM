/**
 * Plain fetch, because the store's 401 handling would try to renew the session of
 * whoever is signed in. Returns a message for the user, or null if it worked.
 */
export async function postJson(url: string, input: unknown): Promise<string | null> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
    if (response.ok) return null
    const body: unknown = await response.json().catch(() => null)
    return body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
      ? body.error
      : 'Something went wrong. Please try again.'
  } catch {
    return 'Network error. Please check your connection and try again.'
  }
}
