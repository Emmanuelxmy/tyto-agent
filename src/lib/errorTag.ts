// What may go in the device log about a caught error: what kind it was, its
// status number and a fixed code. Never its message or other fields, which can
// quote a reply from Google (and so an address or a subject), a sign-in
// address, or what was being spoken.
const word = (v: unknown): string | undefined => (typeof v === 'string' && /^[A-Za-z_]{1,40}$/.test(v) ? v : undefined);

export function errorTag(e: unknown): string {
  if (!e || typeof e !== 'object') return typeof e;
  const { name, status, code, constructor } = e as { name?: unknown; status?: unknown; code?: unknown; constructor?: { name?: unknown } };
  // Classes like GmailError keep the plain name "Error"; the class says more.
  const kind = (name !== 'Error' && word(name)) || word(constructor?.name) || 'Error';
  return [kind, typeof status === 'number' ? status : undefined, word(code)].filter((p) => p !== undefined).join(' ');
}
