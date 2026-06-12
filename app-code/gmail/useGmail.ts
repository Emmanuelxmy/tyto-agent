import { useCallback } from 'react';
import { getValidAccessToken } from '../auth/googleAuth';
import {
  listEmails,
  countUnread,
  getThread,
  sendEmail,
  buildReadEmailsResponse,
  GmailApiError,
  EmailSummary,
} from './gmailClient';
// Spoken-message shape for a single email read. `message` is the full spoken
// readback (header + whole body); `fullBody` is the cleaned body alone so
// "read it in full" can replay it from cache without re-fetching. We read the
// whole email on open — the inbox scan is where summaries live now.
export interface EmailReadResult {
  message: string;
  fullBody?: string;
  from?: string;
  subject?: string;
}

export interface GmailActions {
  readEmails: (filter?: string, maxResults?: number) => Promise<{ message: string; emails: EmailSummary[]; total: number }>;
  readEmailThread: (threadId: string) => Promise<EmailReadResult>;
  readLatest: (opts?: { from?: string }) => Promise<EmailReadResult & { email?: EmailSummary }>;
  // `ok` distinguishes a delivered send from a spoken failure, so the compose
  // flow can keep the draft alive and offer a retry instead of losing minutes
  // of voice dictation to one bad network moment.
  sendNewEmail: (to: string, subject: string, body: string, label?: string) => Promise<{ message: string; ok: boolean }>;
  replyToLatest: (from: string, body: string) => Promise<{ message: string }>;
  // Reply to a known email directly via its cached metadata. Used by triage
  // mode — no need to re-search by name when we already have the thread.
  replyToEmail: (email: EmailSummary, body: string) => Promise<{ message: string; ok: boolean }>;
  // Find the most recent email from a sender WITHOUT reading/summarizing it.
  // Used to give the "reply to <name>" path (outside triage) a real thread to
  // reply into, so the reply threads instead of going out as a new message.
  findLatestFrom: (from: string) => Promise<EmailSummary | null>;
}

// Convert any thrown error to a user-facing spoken message. These are HANDLED
// errors — the caller speaks the returned string — so they must NOT route to
// recordError(): that flips the app into the full-screen, unlabeled crash
// diagnostic, which has no VoiceOver labels or TTS and strands a blind user on
// a routine event like a 401 token expiry (which fires every session once the
// access token ages out). The ErrorBoundary is reserved for genuinely uncaught
// or fatal errors, not API responses we already handle gracefully.
function speakableError(label: string, err: unknown): string {
  if (err instanceof GmailApiError) {
    console.warn(`[gmail] ${label}: ${err.message}`);
    return err.spoken;
  }
  const msg = err instanceof Error ? err.message : String(err);
  console.warn(`[gmail] ${label}: ${msg}`);
  // Never read a raw exception string aloud — "TypeError: Network request
  // failed" means nothing spoken. Translate the common case (offline) and
  // keep the rest generic but actionable.
  if (err instanceof TypeError || /network/i.test(msg)) {
    return "I couldn't reach Gmail — your internet connection may have dropped. Try again in a moment.";
  }
  return 'Something went wrong on my end. Try that again.';
}

export function useGmail(): GmailActions {
  const readEmails = useCallback(async (filter = 'unread', maxResults?: number) => {
    const token = await getValidAccessToken();
    if (!token) {
      return {
        message: "Your Gmail isn't connected yet. Say 'connect Gmail' to get started.",
        emails: [],
        total: 0,
      };
    }
    try {
      const emails = await listEmails(token, filter, maxResults ?? 5);
      // True unread total — the fetched list is capped for speed, so without
      // this we'd tell the user "5 unread" when they have 40. Floor at the
      // fetched length so we never under-report what we're about to read.
      const total = filter === 'unread'
        ? Math.max(await countUnread(token), emails.length)
        : emails.length;
      return { message: buildReadEmailsResponse(emails, total), emails, total };
    } catch (e) {
      return { message: speakableError('useGmail.readEmails', e), emails: [], total: 0 };
    }
  }, []);

  const readEmailThread = useCallback(async (threadId: string) => {
    const token = await getValidAccessToken();
    if (!token) {
      return { message: "Gmail isn't connected. Say 'connect Gmail' first." };
    }
    try {
      const thread = await getThread(token, threadId);
      const latest = thread.messages[thread.messages.length - 1];
      const from = latest.from.replace(/<.*>/, '').trim() || latest.from;
      // getThread already substitutes an image-only fallback string for an empty
      // body, so rawBody is always speakable. Read the whole thing — the inbox
      // scan gave the summary, so opening an email means "read it to me".
      const rawBody = latest.body || 'This email has no readable text.';
      return {
        message: `From ${from}, subject "${latest.subject}". ${rawBody}`,
        fullBody: rawBody,
        from,
        subject: latest.subject,
      };
    } catch (e) {
      return { message: speakableError('useGmail.readEmailThread', e) };
    }
  }, []);

  // Fetch the single most recent email matching opts and read its summarized body.
  // - opts.from: only emails from that name
  // - default: most recent unread (promotions skipped via listEmails)
  const readLatest = useCallback(async (opts?: { from?: string }) => {
    const token = await getValidAccessToken();
    if (!token) {
      return { message: "Gmail isn't connected. Say 'connect Gmail' first." };
    }
    try {
      const filter = opts?.from ? `from:${opts.from}` : 'unread';
      const emails = await listEmails(token, filter, 1);
      if (!emails.length) {
        return {
          message: opts?.from
            ? `I couldn't find a recent email from ${opts.from}.`
            : "You're all caught up — no unread emails.",
        };
      }
      const top = emails[0];
      const thread = await getThread(token, top.threadId);
      const latest = thread.messages[thread.messages.length - 1];
      const from = latest.from.replace(/<.*>/, '').trim() || latest.from;
      const rawBody = latest.body || 'This email has no readable text.';
      return {
        message: `From ${from}, subject "${latest.subject}". ${rawBody}`,
        email: top,
        fullBody: rawBody,
        from,
        subject: latest.subject,
      };
    } catch (e) {
      return { message: speakableError('useGmail.readLatest', e) };
    }
  }, []);

  const sendNewEmail = useCallback(async (to: string, subject: string, body: string, label?: string) => {
    const token = await getValidAccessToken();
    if (!token) {
      return { message: "Gmail isn't connected. Say 'connect Gmail' first.", ok: false };
    }
    try {
      await sendEmail(token, { to, subject, body });
      return { message: `Done — sent to ${label || to}.`, ok: true };
    } catch (e) {
      return { message: speakableError('useGmail.sendNewEmail', e), ok: false };
    }
  }, []);

  // Reply directly to an email we already have the metadata for (triage mode).
  // Avoids the listEmails + getThread roundtrip that replyToLatest does.
  const replyToEmail = useCallback(async (email: EmailSummary, body: string) => {
    const token = await getValidAccessToken();
    if (!token) {
      return { message: "Gmail isn't connected. Say 'connect Gmail' first.", ok: false };
    }
    try {
      // The thread fetch is still needed to get the latest message-id for In-Reply-To,
      // but we skip the listEmails search.
      const thread = await getThread(token, email.threadId);
      const latest = thread.messages[thread.messages.length - 1];
      await sendEmail(token, {
        to: latest.from,
        subject: latest.subject.startsWith('Re:') ? latest.subject : `Re: ${latest.subject}`,
        body,
        replyToMessageId: latest.id,
        threadId: thread.id,
      });
      const name = latest.from.replace(/<.*>/, '').trim() || latest.from;
      return { message: `Reply sent to ${name}.`, ok: true };
    } catch (e) {
      return { message: speakableError('useGmail.replyToEmail', e), ok: false };
    }
  }, []);

  const replyToLatest = useCallback(async (from: string, body: string) => {
    const token = await getValidAccessToken();
    if (!token) {
      return { message: "Gmail isn't connected. Say 'connect Gmail' first." };
    }
    try {
      const emails = await listEmails(token, `from:${from}`, 1);
      if (!emails.length) {
        return { message: `I couldn't find a recent email from ${from}.` };
      }
      const thread = await getThread(token, emails[0].threadId);
      const latest = thread.messages[thread.messages.length - 1];
      await sendEmail(token, {
        to: latest.from,
        subject: `Re: ${latest.subject}`,
        body,
        replyToMessageId: latest.id,
        threadId: thread.id,
      });
      const name = latest.from.replace(/<.*>/, '').trim() || from;
      return { message: `Reply sent to ${name}.` };
    } catch (e) {
      return { message: speakableError('useGmail.replyToLatest', e) };
    }
  }, []);

  const findLatestFrom = useCallback(async (from: string): Promise<EmailSummary | null> => {
    const token = await getValidAccessToken();
    if (!token) return null;
    try {
      const emails = await listEmails(token, `from:${from}`, 1);
      return emails[0] ?? null;
    } catch (e) {
      console.warn(`[gmail] findLatestFrom: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }, []);

  return { readEmails, readEmailThread, readLatest, sendNewEmail, replyToLatest, replyToEmail, findLatestFrom };
}
