// Context-scoped Apple SFSpeechRecognizer contextualStrings & task hints.
// Keeps high-frequency email/editing verbs strongly weighted in command and
// review turns while keeping dictation clean so natural prose (e.g. "chew")
// is never distorted toward commands.
//
// Privacy: never includes email bodies or subjects — only generic action
// vocabulary and bounded contact/sender name hints already disclosed in privacy.html.

import type { ListenMode } from './listener';

export type ListenContext = 'general' | 'reading' | 'review' | 'recipient' | 'dictation';

const CORE_ACTION_VOCAB = [
  'Tyto',
  'check my email',
  'important',
  'inbox',
  'unread',
  'read the last one',
  'read the exact words',
  'the other one',
  'go back',
  'keep going',
  'next',
  'previous',
  'reply',
  'reply saying',
  'tell him',
  'tell her',
  'archive',
  'delete',
  'undo',
  'repeat',
  'help',
  'pause',
  'stop listening',
  'check sent',
];

const REVIEW_EDIT_VOCAB = [
  'change',
  'change that',
  'change it',
  'actually change it',
  'revise',
  'edit',
  'read that back',
  'read it back',
  'less formal',
  'more formal',
  'shorter',
  'warmer',
  'undo',
  'start over',
  'never mind',
  'cancel',
  'send it',
  'spell address',
  'check sent',
  'fifteen',
  'fifty',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

const RECIPIENT_VOCAB = [
  'at gmail dot com',
  'the other one',
  'first one',
  'second one',
  'spell it',
  'cancel',
];

const MAX_CONTEXTUAL_STRINGS = 80;

export function buildContextualStrings(
  mode: ListenMode,
  context: ListenContext,
  dynamicHints: string[] = [],
): string[] {
  const cleanHints = dynamicHints
    .map((h) => h.trim())
    .filter((h) => h.length > 0 && h.length <= 40);

  if (mode === 'dictation' || context === 'dictation') {
    // Keep dictation neutral: only minimal recipient/thread name hints so
    // Apple's dictation LM doesn't bias natural words toward command verbs.
    return dedupe(cleanHints.slice(0, 12));
  }

  if (context === 'review') {
    // Prioritize edit & review verbs (e.g. "change", "fifteen", "Friday") so
    // they aren't diluted by 50 unrelated contact names.
    return dedupe([...REVIEW_EDIT_VOCAB, ...cleanHints.slice(0, 15)]).slice(0, MAX_CONTEXTUAL_STRINGS);
  }

  if (context === 'recipient') {
    return dedupe([...cleanHints.slice(0, 50), ...RECIPIENT_VOCAB]).slice(0, MAX_CONTEXTUAL_STRINGS);
  }

  // General / reading commands: core actions + editing/clarification words +
  // bounded name hints for sender search ("Anything from Alex?").
  return dedupe([
    ...CORE_ACTION_VOCAB,
    'change',
    'never mind',
    'fifteen',
    'fifty',
    ...cleanHints.slice(0, 35),
  ]).slice(0, MAX_CONTEXTUAL_STRINGS);
}

// Apple SFSpeechRecognitionTaskHint guidance:
// - 'dictation' improves multi-sentence natural prose & punctuation.
// - 'unspecified' handles mixed conversational commands & short phrases better
//   than 'confirmation' (which over-constrains to yes/no) or 'search'.
export function taskHintFor(mode: ListenMode): 'dictation' | 'unspecified' {
  return mode === 'dictation' ? 'dictation' : 'unspecified';
}

function dedupe(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}
