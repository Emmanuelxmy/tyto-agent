// What the logs may say about a failed request: status, type and a short code.
// Never an error's message: a provider's can name the account or quote the
// request, and the request holds what somebody said or wrote.
const word = (v: unknown): string | undefined => (typeof v === 'string' && /^[A-Za-z_]{1,60}$/.test(v) ? v : undefined);

// runTask's own two failures, told apart without passing their text on.
function codeFor(message: unknown): string | undefined {
  const text = typeof message === 'string' ? message : '';
  const unfinished = text.match(/^unfinished answer \(stop_reason=([a-z_]+)\)$/);
  if (unfinished) return `unfinished_${unfinished[1]}`;
  return text.startsWith('unreadable answer') ? 'unreadable' : undefined;
}

export function errorFields(e: unknown): { status?: number; type?: string; code?: string } {
  const { status, type, code, name, message, constructor } = (e && typeof e === 'object' ? e : {}) as Record<string, any>;
  return {
    status: typeof status === 'number' ? status : undefined,
    // The API's own error type where there is one, else the error's class.
    type: word(type) ?? (name !== 'Error' ? word(name) : undefined) ?? word(constructor?.name),
    code: word(code) ?? codeFor(message),
  };
}
