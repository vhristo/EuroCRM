export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Polls until `check` returns something truthy, and fails loudly if it never does. */
export async function waitUntil(description, check, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const result = await check()
    if (result) return result
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${description}`)
    await sleep(100)
  }
}
