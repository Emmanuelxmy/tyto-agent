// Nothing Tyto waits for may hang: a silent app is a dead end for someone who
// can't see the screen.

const REQUEST_TIMEOUT_MS = 12000;

// fetch that fails, instead of waiting indefinitely, on a connection that
// never answers.
export async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = REQUEST_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Resolves when the work settles or the time is up, whichever comes first.
export async function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); });
  await Promise.race([work.then(() => {}, () => {}), limit]);
  clearTimeout(timer);
}
