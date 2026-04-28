import { useCallback } from 'react';
import { getValidAccessToken } from '../auth/googleAuth';
import {
  listEmails,
  getThread,
  sendEmail,
  buildReadEmailsResponse,
  EmailSummary,
} from './gmailClient';

export interface GmailActions {
  readEmails: (filter?: string) => Promise<{ message: string; emails: EmailSummary[] }>;
  readEmailThread: (threadId: string) => Promise<{ message: string }>;
  sendNewEmail: (to: string, subject: string, body: string) => Promise<{ message: string }>;
  replyToLatest: (from: string, body: string) => Promise<{ message: string }>;
}

export function useGmail(): GmailActions {
  const readEmails = useCallback(async (filter = 'unread') => {
    const token = await getValidAccessToken();
    if (!token) {
      return {
        message: "Your Gmail isn't connected yet. Say 'connect Gmail' to get started.",
        emails: [],
      };
    }

    try {
      const emails = await listEmails(token, filter);
      return { message: buildReadEmailsResponse(emails), emails };
    } catch {
      return {
        message: "I couldn't reach your Gmail. Check your connection and try again.",
        emails: [],
      };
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
      const body = latest.body.length > 500
        ? latest.body.slice(0, 500) + '…'
        : latest.body;
      return {
        message: `From ${from}. ${body || 'This email has no readable text.'}`,
      };
    } catch {
      return { message: "I couldn't load that email. Please try again." };
    }
  }, []);

  const sendNewEmail = useCallback(async (to: string, subject: string, body: string) => {
    const token = await getValidAccessToken();
    if (!token) {
      return { message: "Gmail isn't connected. Say 'connect Gmail' first." };
    }

    try {
      await sendEmail(token, { to, subject, body });
      return { message: `Done — email sent to ${to}.` };
    } catch {
      return { message: "I couldn't send that email. Please try again." };
    }
  }, []);

  const replyToLatest = useCallback(async (from: string, body: string) => {
    const token = await getValidAccessToken();
    if (!token) {
      return { message: "Gmail isn't connected. Say 'connect Gmail' first." };
    }

    try {
      // Find the most recent email from this person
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
    } catch {
      return { message: "I couldn't send that reply. Please try again." };
    }
  }, []);

  return { readEmails, readEmailThread, sendNewEmail, replyToLatest };
}
