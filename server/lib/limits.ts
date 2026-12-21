// Per-person daily cap. In-memory, so it resets when an instance recycles —
// it exists to stop one runaway client, not to be exact. The real ceiling on
// spend is the monthly limit set on the Anthropic account.
// A blank or mistyped setting means the default, not "one a day" or "none".
const configured = process.env.DAILY_REQUEST_LIMIT?.trim() ? Number(process.env.DAILY_REQUEST_LIMIT) : NaN;
const DAILY_LIMIT = configured >= 0 ? configured : 400;

const counts = new Map<string, { day: string; n: number }>();

export function allowRequest(sub: string): boolean {
  const day = new Date().toISOString().slice(0, 10);
  const entry = counts.get(sub);
  if (!entry || entry.day !== day) {
    counts.set(sub, { day, n: 1 });
    return DAILY_LIMIT >= 1;
  }
  entry.n += 1;
  return entry.n <= DAILY_LIMIT;
}
