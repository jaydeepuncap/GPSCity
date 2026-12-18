/**
 * Technical detail of a failure goes to the server log only (Cloudflare's
 * Workers logs, read by the developer), never to a staff screen: staff see a
 * plain sentence instead. Only the error's name and message are written, cut
 * to 1,000 characters; never pass tokens, request bodies or customer data.
 */
export function logFailure(where: string, err: unknown, extra?: Record<string, unknown>): void {
  const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  console.error(`[${where}]`, detail.slice(0, 1000), ...(extra ? [extra] : []));
}
