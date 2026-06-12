import { useState, useCallback } from 'react';
import { resolveContact, GmailContact, EmailSummary } from '../gmail/gmailClient';
import { getCachedContact, setCachedContact } from '../gmail/contactCache';
import { getValidAccessToken } from '../auth/googleAuth';
import { draftEmail, editDraft, localMatch } from '../ai/intentParser';

export type ComposeStep =
  | 'idle'
  | 'to'                // need recipient (email or name)
  | 'disambiguate'      // multiple matches — user picks one
  | 'topic'             // recipient locked; ask user what the email is about
  | 'editing'           // user said "edit" at confirm; awaiting subject/body choice or free instruction
  | 'editing_subject'   // user picked "subject"; awaiting new subject (verbatim replace)
  | 'editing_body'      // user picked "body"; awaiting new body (verbatim replace)
  | 'confirm';          // draft is ready; awaiting send/edit/redo/cancel

export interface ComposeState {
  step: ComposeStep;
  to: string;          // resolved email address
  toName: string;      // friendly name (falls back to email)
  subject: string;
  body: string;
  candidates: GmailContact[]; // populated when step === 'disambiguate'
  // Holds a topic the user already supplied while still on the 'to' step,
  // so "send an email about sushi" doesn't lose the topic when we ask
  // "Who should I send it to?" first.
  pendingTopic: string;
  // Non-null when this compose is a REPLY. Carries the email being replied to
  // so the send threads correctly (In-Reply-To + threadId + "Re:" subject) via
  // replyToEmail(), instead of going out as a disconnected new message with an
  // AI-invented subject. The AI still drafts the reply BODY from the topic.
  replyTo: EmailSummary | null;
}

export interface ComposeFlowResult {
  composeState: ComposeState;
  isComposing: boolean;
  startCompose: (prefill?: { to?: string; topic?: string; replyTo?: EmailSummary }) => Promise<string>;
  advanceCompose: (input: string) => Promise<ComposeAdvanceResult>;
  cancelCompose: () => void;
  // Re-arm the confirm step with a finished draft. Used when the SEND fails
  // (network blip, Gmail hiccup) — the user spent real effort dictating this
  // email, so instead of losing it we put it back on the table for "send"
  // (retry) / "edit" / "cancel".
  restoreDraft: (draft: { to: string; toName: string; subject: string; body: string; replyTo: EmailSummary | null }) => void;
}

export type ComposeAdvanceResult =
  | { done: false; prompt: string }
  | { done: true; to: string; toLabel: string; subject: string; body: string; replyTo: EmailSummary | null }
  | { cancelled: true; prompt: string };

const INITIAL: ComposeState = { step: 'idle', to: '', toName: '', subject: '', body: '', candidates: [], pendingTopic: '', replyTo: null };

// Send: ship it.
const SEND_WORDS = new Set([
  'send', 'send it', 'send now', 'send the email', 'send email',
  'yes', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'okay send',
  'go', 'go ahead', 'confirm', 'do it', 'ship it', "looks good", 'sounds good',
]);
// Edit: AI revises the current draft based on the next thing the user says.
const EDIT_WORDS = new Set([
  'edit', 'change', 'change it', 'tweak', 'adjust', 'fix', 'revise', 'reword',
]);
// Redo: throw away the draft and start over from "who is it to".
const REDO_WORDS = new Set([
  'redo', 'restart', 'start over', 'no start over', 'no redo', 'do it again', 'try again',
]);
// Cancel: end the compose entirely.
const CANCEL_WORDS = new Set([
  'cancel', 'cancel email', 'cancel the email', 'never mind', 'nevermind', 'stop', 'forget it',
]);
// Read-back: re-read the current draft aloud, then stay at confirm. Mike Fish
// asked for this — saying "read it" used to fall through to the catch-all and
// trap the user in the send/edit/cancel loop with no way to hear the draft.
const READ_WORDS = new Set([
  'read it', 'read it back', 'read that', 'read that back', 'read the draft',
  'read back', 'read it to me', 'read', 'read again', 'say it again',
  'what does it say', 'repeat', 'repeat it',
]);
// "Help" mid-compose. The main help intent never reaches executeIntent while
// composing (all input routes through advanceCompose), so a lost user had no
// way to ask what their options were. Answer with guidance for the CURRENT
// step and don't change state.
const HELP_RE = /^(help|help me|what can i say|what do i say|what are my options|options|i'?m lost|i'?m stuck|i don'?t know what to say)$/;

function helpForStep(state: ComposeState): string {
  switch (state.step) {
    case 'to':
      return 'Say the name of someone you email, like "Sarah" — or say their full email address. Say "cancel" to stop.';
    case 'disambiguate':
      return `Pick one: ${describeCandidates(state.candidates)}. You can also say "the first" or "the second", or "cancel".`;
    case 'topic':
      return "Just tell me what you want the email to say — talk naturally and I'll tidy it up. Say \"cancel\" to stop.";
    case 'editing':
      return 'Say "subject" or "body" to replace that part, describe a change like "make it shorter", or say "cancel".';
    case 'editing_subject':
      return 'Say the new subject line, or say "cancel" to discard the email.';
    case 'editing_body':
      return 'Say the new body — the whole message. Or say "cancel" to discard the email.';
    case 'confirm':
      return 'Say "send" to send it, "read it back" to hear it again, "edit" to change it, "redo" to start over, or "cancel" to discard.';
    default:
      return 'Say "cancel" to start over.';
  }
}

function looksLikeEmail(s: string): boolean {
  return /\S+@\S+\.\S+/.test(s);
}

// Reply subject = the original subject with a single "Re:" prefix. We surface
// this in the spoken readback so the user confirms the real (threaded) subject,
// not an AI-invented one. replyToEmail() computes the authoritative version
// from the latest message at send time; this keeps the readback honest.
function replySubject(subject: string): string {
  const s = (subject || '').trim();
  return /^re:/i.test(s) ? s : `Re: ${s}`;
}

// Split a raw From header ("Alex Doe <alex@x.com>" or "alex@x.com") into a
// display name + bare email for the reply recipient phrasing.
function parseFrom(from: string): { email: string; name: string } {
  const angle = from.match(/<([^>]+)>/);
  const email = (angle ? angle[1] : from).trim();
  const name = from.replace(/<[^>]*>/, '').trim().replace(/^"|"$/g, '');
  return { email, name };
}

// Derive a clean first-name to use in spoken prompts and email greetings.
// Falls back to the local-part of the email if the "name" is missing or is
// itself an email (which happens when From headers have no display name).
function friendlyName(name: string | undefined, email: string): string {
  if (name && !looksLikeEmail(name) && name.toLowerCase() !== email.toLowerCase()) {
    // Real display name — use the first word so "Emmanuel Maclaren-Yansouni" → "Emmanuel"
    return name.trim().split(/\s+/)[0] || name.trim();
  }
  // Use the first segment of the local part: "emmanuel.maclaren.yansouni" → "Emmanuel"
  const local = email.split('@')[0] ?? email;
  const first = local.split(/[._\-+]/)[0] ?? local;
  if (!first) return email;
  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

function describeCandidates(candidates: GmailContact[]): string {
  const labels = candidates.map((c) => {
    const domain = c.email.split('@')[1]?.split('.')[0] ?? c.email;
    return domain;
  });
  if (labels.length === 2) return `${labels[0]} or ${labels[1]}`;
  return `${labels.slice(0, -1).join(', ')}, or ${labels[labels.length - 1]}`;
}

function matchCandidate(input: string, candidates: GmailContact[]): GmailContact | null {
  const lower = input.toLowerCase().trim();
  // Numeric / positional selection
  const numberWord: Record<string, number> = {
    'one': 0, 'first': 0, '1': 0,
    'two': 1, 'second': 1, '2': 1,
    'three': 2, 'third': 2, '3': 2,
    'four': 3, 'fourth': 3, '4': 3,
  };
  for (const [word, idx] of Object.entries(numberWord)) {
    if (lower === word || lower === `the ${word}` || lower === `the ${word} one` || lower.includes(`${word} one`)) {
      return candidates[idx] ?? null;
    }
  }
  // Domain match: "gmail", "proton", "work"
  for (const c of candidates) {
    const domainStem = c.email.split('@')[1]?.split('.')[0]?.toLowerCase() ?? '';
    if (domainStem && (lower === domainStem || lower.includes(domainStem))) return c;
  }
  // Direct email match
  for (const c of candidates) {
    if (lower === c.email.toLowerCase()) return c;
    if (c.email.toLowerCase().includes(lower) && lower.length > 3) return c;
  }
  // Display name match
  for (const c of candidates) {
    if (!c.name) continue;
    const name = c.name.toLowerCase();
    if (name === lower || name.includes(lower)) return c;
    const words = name.split(/[\s.\-_]+/);
    if (words.some((w) => w === lower || w.startsWith(lower))) return c;
  }
  return null;
}

export function useComposeFlow(): ComposeFlowResult {
  const [composeState, setComposeState] = useState<ComposeState>(INITIAL);
  const isComposing = composeState.step !== 'idle';

  // Resolve the "to" field. Returns the next prompt + sets state appropriately.
  // Always finishes in either 'topic' (recipient locked, drafting next),
  // 'disambiguate' (multiple matches), or 'to' (couldn't resolve, asking again).
  async function lockRecipient(
    toRaw: string,
    setState: (s: ComposeState) => void,
    pendingTopic: string,
  ): Promise<string> {
    const trimmed = toRaw.trim();
    if (!trimmed) {
      setState({ step: 'to', to: '', toName: '', subject: '', body: '', candidates: [], pendingTopic, replyTo: null });
      return 'Who should I send it to?';
    }
    if (looksLikeEmail(trimmed)) {
      return enterTopicOrDraft(trimmed, '', pendingTopic, setState);
    }
    // Cache check first — repeat sends to the same person skip the Gmail
    // roundtrip entirely. ~300ms saved per name → instant feels native.
    const cached = await getCachedContact(trimmed);
    if (cached) {
      return enterTopicOrDraft(cached.email, cached.name || trimmed, pendingTopic, setState);
    }
    const token = await getValidAccessToken();
    if (!token) {
      // Don't ask for an email address — send would still fail without a valid
      // token. Direct the user to re-auth instead. Reset compose state so they
      // can start clean once Gmail is reconnected.
      setState(INITIAL);
      return `Your Gmail sign-in expired. Say "connect Gmail" to reconnect, then ask me to send the email again.`;
    }
    let matches: GmailContact[] = [];
    try { matches = await resolveContact(token, trimmed); } catch {}
    if (matches.length === 0) {
      setState({ step: 'to', to: '', toName: '', subject: '', body: '', candidates: [], pendingTopic, replyTo: null });
      // Friendlier message — doesn't dead-end. Hint at saying the email,
      // OR re-saying the name more clearly (in case STT got it wrong),
      // OR cancelling.
      return `I couldn't find anyone named ${trimmed} in your emails. Say their email address, or say 'cancel' to start over.`;
    }
    // Single match — obvious pick. Cache it and proceed.
    if (matches.length === 1) {
      setCachedContact(trimmed, matches[0]).catch(() => {});
      return enterTopicOrDraft(matches[0].email, matches[0].name || trimmed, pendingTopic, setState);
    }
    // Multiple matches — auto-pick when there's a clear frequency winner so
    // we don't make a blind user answer "which Sarah?" if there's an obvious
    // answer. resolveContact returns sorted by message count desc, so
    // matches[0] is the most-corresponded-with. We require count >= 2 AND
    // strictly more than the runner-up — otherwise (e.g. 1 message from each
    // of 3 Sarahs) we still disambiguate to avoid a coin flip. The recipient
    // readback ("Sending to Sarah at s@example.com — what's the email about?")
    // is the user's confirmation step; they say 'cancel' if wrong.
    const top = matches[0];
    const next = matches[1];
    const topCount = top.count ?? 0;
    const nextCount = next?.count ?? 0;
    if (topCount >= 2 && topCount > nextCount) {
      setCachedContact(trimmed, top).catch(() => {});
      return enterTopicOrDraft(top.email, top.name || trimmed, pendingTopic, setState);
    }
    // Carry pendingTopic through disambiguation so it's still there when they pick one.
    setState({ step: 'disambiguate', to: '', toName: '', subject: '', body: '', candidates: matches, pendingTopic, replyTo: null });
    return `I found ${matches.length} ${trimmed}s — ${describeCandidates(matches)}. Which one?`;
  }

  // Recipient is locked; either draft immediately (topic given) or ask for the topic.
  async function enterTopicOrDraft(
    to: string,
    name: string,
    pendingTopic: string,
    setState: (s: ComposeState) => void,
    replyTo: EmailSummary | null = null,
  ): Promise<string> {
    // friendlyName: clean first name for spoken prompts + email greeting.
    // Decouples "what we store for state" (toName) from "what we use in the
    // draft greeting" (always a clean first name).
    const friendly = friendlyName(name, to);
    const toName = friendly;
    const sameAsEmail = name && name.toLowerCase() === to.toLowerCase();
    // Spoken intro: if we have a real display name (not the email itself), say "X at Y";
    // otherwise just say the email once.
    const recipientPhrase = name && !sameAsEmail && !looksLikeEmail(name)
      ? `${name} at ${to}`
      : to;
    const verb = replyTo ? 'Replying to' : 'Sending to';

    if (pendingTopic) {
      const drafted = await draftEmail({ recipient: friendly, topic: pendingTopic });
      // Topic has been consumed into a draft — clear pendingTopic going forward.
      // In reply mode the subject is forced to "Re: <original>" regardless of
      // what the AI suggested, so the readback matches the threaded send.
      if (drafted) {
        const subject = replyTo ? replySubject(replyTo.subject) : drafted.subject;
        setState({ step: 'confirm', to, toName, subject, body: drafted.body, candidates: [], pendingTopic: '', replyTo });
        return `${verb} ${recipientPhrase}. ${draftReadback(subject, drafted.body)} Send, edit, or cancel?`;
      }
      // Draft failed — fall back to using the raw topic as body.
      const subject = replyTo ? replySubject(replyTo.subject) : pendingTopic.slice(0, 60);
      setState({ step: 'confirm', to, toName, subject, body: pendingTopic, candidates: [], pendingTopic: '', replyTo });
      return `${verb} ${recipientPhrase}. ${draftReadback(subject, pendingTopic)} Send, edit, or cancel?`;
    }
    setState({ step: 'topic', to, toName, subject: '', body: '', candidates: [], pendingTopic: '', replyTo });
    return `${verb} ${recipientPhrase}. What's the email about?`;
  }

  const startCompose = useCallback(
    async (prefill?: { to?: string; topic?: string; replyTo?: EmailSummary }): Promise<string> => {
      const pendingTopic = prefill?.topic?.trim() ?? '';
      // Reply mode: the recipient and the thread are already known from the
      // email being replied to. Skip contact resolution and go straight to
      // drafting — the send threads via replyToEmail().
      if (prefill?.replyTo) {
        const { email, name } = parseFrom(prefill.replyTo.from);
        return enterTopicOrDraft(email, name, pendingTopic, setComposeState, prefill.replyTo);
      }
      const toRaw = prefill?.to?.trim() ?? '';
      if (!toRaw) {
        // Stash the topic — we'll pick it up after the user gives us a recipient.
        setComposeState({ ...INITIAL, step: 'to', pendingTopic });
        return 'Who should I send it to?';
      }
      return lockRecipient(toRaw, setComposeState, pendingTopic);
    },
    [],
  );

  const advanceCompose = useCallback(
    async (input: string): Promise<ComposeAdvanceResult> => {
      const trimmed = input.trim();
      const lower = trimmed.toLowerCase();

      if (CANCEL_WORDS.has(lower)) {
        setComposeState(INITIAL);
        return { cancelled: true, prompt: 'Okay, email discarded. What next?' };
      }

      const current = composeState;

      // "Help" answers with options for the current step, state unchanged.
      if (HELP_RE.test(lower)) {
        return { done: false, prompt: helpForStep(current) };
      }

      switch (current.step) {
        case 'to': {
          if (!trimmed) return { done: false, prompt: "Who's it to?" };
          // If the input looks like a full sentence/command (not just a name
          // or email), the user likely re-issued a compose command rather
          // than answering the "who" prompt. Try to re-parse via the same
          // local matcher used at the intent stage — extract recipient + topic
          // if we can. This recovers from cases like the user saying
          // "send an email to alex about coffee" at the 'to' step instead of
          // just "alex".
          const wordCount = trimmed.split(/\s+/).length;
          const sentenceShaped =
            wordCount > 3 ||
            /\b(send|email|message|tell|saying|about)\b/i.test(trimmed);
          if (sentenceShaped && !looksLikeEmail(trimmed)) {
            const reparsed = localMatch(trimmed);
            if (reparsed?.action === 'compose_email' && reparsed.params.to) {
              const prompt = await lockRecipient(
                reparsed.params.to,
                setComposeState,
                reparsed.params.body || current.pendingTopic,
              );
              return { done: false, prompt };
            }
          }
          // Carry any topic the user already gave (from the original compose
          // command) into recipient resolution — so we don't lose it.
          const prompt = await lockRecipient(trimmed, setComposeState, current.pendingTopic);
          return { done: false, prompt };
        }

        case 'disambiguate': {
          const picked = matchCandidate(trimmed, current.candidates);
          if (!picked) {
            return {
              done: false,
              prompt: `Pick one: ${describeCandidates(current.candidates)}.`,
            };
          }
          const prompt = await enterTopicOrDraft(picked.email, picked.name, current.pendingTopic, setComposeState);
          return { done: false, prompt };
        }

        case 'topic': {
          if (!trimmed) return { done: false, prompt: 'What should the email be about?' };
          // Draft from the topic the user just spoke.
          // toName is already the friendly first name (set by enterTopicOrDraft).
          const drafted = await draftEmail({
            recipient: current.toName || friendlyName(undefined, current.to),
            topic: trimmed,
          });
          if (drafted) {
            const subject = current.replyTo ? replySubject(current.replyTo.subject) : drafted.subject;
            setComposeState({ ...current, step: 'confirm', subject, body: drafted.body });
            return { done: false, prompt: `${draftReadback(subject, drafted.body)} Send, edit, or cancel?` };
          }
          // Draft failed — fall back: subject is the topic, body is the topic.
          const fallbackSubject = current.replyTo ? replySubject(current.replyTo.subject) : trimmed.slice(0, 60);
          setComposeState({ ...current, step: 'confirm', subject: fallbackSubject, body: trimmed });
          return { done: false, prompt: `${draftReadback(fallbackSubject, trimmed)} Send, edit, or cancel?` };
        }

        case 'editing': {
          if (!trimmed) {
            // Re-ask if user said nothing — accessible re-prompt.
            const subjectClause = current.replyTo
              ? "I can change the body — the subject stays the same for replies."
              : 'Say "subject" or "body" — or describe a specific change.';
            return { done: false, prompt: `What would you like to change? ${subjectClause}` };
          }
          // Mike Fish (AppleVis tester) flagged that the old free-form prompt
          // confused him — saying "the subject" did nothing because the AI
          // edit path couldn't act on a target name alone. New structure:
          //   - "subject" / "body" → deterministic verbatim replace path
          //   - anything else      → AI edit (the old free-form behavior)
          const wantsSubject = /^(the )?subject( line)?$|^edit (the )?subject$|^change (the )?subject$/i.test(trimmed);
          const wantsBody = /^(the )?body$|^(the )?message( body)?$|^edit (the )?body$|^change (the )?body$/i.test(trimmed);
          if (wantsSubject) {
            if (current.replyTo) {
              return {
                done: false,
                prompt: `The subject stays "${current.subject}" because this is a reply. Say "body" to edit the body, or describe a specific change.`,
              };
            }
            setComposeState({ ...current, step: 'editing_subject' });
            return { done: false, prompt: 'Say the new subject.' };
          }
          if (wantsBody) {
            setComposeState({ ...current, step: 'editing_body' });
            return { done: false, prompt: 'Say the new body — the whole thing.' };
          }
          // Free-form AI edit (the original path) for instructions like
          // "make it shorter" or "change Thursday to Friday".
          const revised = await editDraft(current.subject, current.body, trimmed);
          if (!revised) {
            return {
              done: false,
              prompt: "I couldn't apply that. Say \"subject\" or \"body\" to replace just that part, or try a different instruction.",
            };
          }
          const revisedSubject = current.replyTo ? replySubject(current.replyTo.subject) : revised.subject;
          setComposeState({ ...current, step: 'confirm', subject: revisedSubject, body: revised.body });
          return { done: false, prompt: `Updated. ${draftReadback(revisedSubject, revised.body)} Send, edit again, or cancel?` };
        }

        case 'editing_subject': {
          if (!trimmed) return { done: false, prompt: 'Say the new subject.' };
          setComposeState({ ...current, step: 'confirm', subject: trimmed });
          return { done: false, prompt: `Subject changed. ${draftReadback(trimmed, current.body)} Send, edit again, or cancel?` };
        }

        case 'editing_body': {
          if (!trimmed) return { done: false, prompt: 'Say the new body.' };
          setComposeState({ ...current, step: 'confirm', body: trimmed });
          return { done: false, prompt: `Body changed. ${draftReadback(current.subject, trimmed)} Send, edit again, or cancel?` };
        }

        case 'confirm': {
          const bare = lower.replace(/[.!,?;:]+$/, '').trim();
          if (firstHit(lower, SEND_WORDS)) {
            const { to, toName, subject, body, replyTo } = current;
            setComposeState(INITIAL);
            return { done: true, to, toLabel: toName || to, subject, body, replyTo };
          }
          // Read the draft back, then stay at confirm (item 3 — Mike Fish).
          if (READ_WORDS.has(bare)) {
            return {
              done: false,
              prompt: `${draftReadback(current.subject, current.body)} Send, edit, or cancel?`,
            };
          }
          // Direct "edit subject" / "edit body" — jump straight to the verbatim
          // replace path without the intermediate "subject or body?" question
          // (Mike asked for explicit commands).
          if (/^(edit|change|fix|update|redo)\s+(the\s+)?subject(\s+line)?$/.test(bare)) {
            if (current.replyTo) {
              return {
                done: false,
                prompt: `The subject stays "${current.subject}" on a reply. Say "edit body", "read it back", "send", or "cancel".`,
              };
            }
            setComposeState({ ...current, step: 'editing_subject' });
            return { done: false, prompt: 'Say the new subject.' };
          }
          if (/^(edit|change|fix|update|redo)\s+(the\s+)?(body|message|email|content)$/.test(bare)) {
            setComposeState({ ...current, step: 'editing_body' });
            return { done: false, prompt: 'Say the new body — the whole thing.' };
          }
          if (firstHit(lower, EDIT_WORDS)) {
            setComposeState({ ...current, step: 'editing' });
            // Discoverable structure for blind users: name the two targets
            // explicitly so they don't have to guess what counts as an
            // editable thing. Free-form instructions still work.
            const prompt = current.replyTo
              ? 'I can change the body — the subject stays the same for replies. Say the new body, or describe a specific change.'
              : 'Do you want to change the subject or the body? Say "subject", "body", or describe a specific change like "make it shorter".';
            return { done: false, prompt };
          }
          if (firstHit(lower, REDO_WORDS)) {
            setComposeState({ ...INITIAL, step: 'to' });
            return { done: false, prompt: 'Sure — who should I send it to?' };
          }
          return {
            done: false,
            prompt: `Say "send", "read it back" to hear it again, "edit" to change it, "redo" to start over, or "cancel".`,
          };
        }

        default:
          return { done: false, prompt: 'Something went wrong. Say "cancel" to start over.' };
      }
    },
    [composeState],
  );

  const cancelCompose = useCallback(() => {
    setComposeState(INITIAL);
  }, []);

  const restoreDraft = useCallback(
    (draft: { to: string; toName: string; subject: string; body: string; replyTo: EmailSummary | null }) => {
      setComposeState({
        step: 'confirm',
        to: draft.to,
        toName: draft.toName,
        subject: draft.subject,
        body: draft.body,
        candidates: [],
        pendingTopic: '',
        replyTo: draft.replyTo,
      });
    },
    [],
  );

  return { composeState, isComposing, startCompose, advanceCompose, cancelCompose, restoreDraft };
}

// Match a confirm word strictly. We only count the input as a confirmation
// if it IS the keyword (possibly with leading polite filler and trailing
// punctuation) — NOT just because it starts with one. This prevents
// "send it to old montreal tonight" from being interpreted as "send".
function firstHit(lower: string, set: Set<string>): boolean {
  const trimmed = lower.replace(/[.!,?;:]+$/, '').trim();
  if (set.has(trimmed)) return true;
  // Also try stripping one leading polite filler so "ok send" / "yes send" still match.
  const stripped = trimmed.replace(/^(yes|yeah|yep|ok|okay|please|now)\s+/, '').trim();
  if (stripped.length > 0 && stripped !== trimmed && set.has(stripped)) return true;
  return false;
}

// Spoken readback of a draft. Keep it tight — the user doesn't need pre-amble.
function draftReadback(subject: string, body: string): string {
  return `Subject "${subject}". Body: ${body}.`;
}
