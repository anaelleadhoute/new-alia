/**
 * The three dots WhatsApp shows while Alia prepares her answer. WhatsApp removes them after about 25 seconds,
 * or as soon as a message is sent (such as "one minute…"), so they are shown again regularly until the answer is ready.
 */

/** Short, so the dots come back soon after a message sent while Alia is still working. */
export const RENEW_MS = 10 * 1000;

/**
 * Shows the dots now and keeps them. `show` makes one request to WhatsApp; if it fails, the answer matters more
 * and nothing is thrown. Await the returned function before sending the answer: it also waits for a request still
 * on its way, which would otherwise bring the dots back after the answer.
 */
export function keepTyping(show: () => Promise<unknown>, everyMs = RENEW_MS): () => Promise<void> {
  let running: Promise<void> | undefined;
  let failed = false;
  const once = () => {
    if (running || failed) return;
    running = (async () => {
      try {
        await show();
      } catch (err: any) {
        failed = true; // no point asking again for this message
        console.error('[lean] typing dots failed:', JSON.stringify(err?.response?.data || err?.message || String(err)));
      } finally {
        running = undefined;
      }
    })();
  };
  once();
  const timer = setInterval(once, everyMs);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
