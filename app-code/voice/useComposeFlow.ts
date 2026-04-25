import { useState, useCallback } from 'react';

export type ComposeStep = 'idle' | 'to' | 'subject' | 'body' | 'confirm';

export interface ComposeState {
  step: ComposeStep;
  to: string;
  subject: string;
  body: string;
}

export interface ComposeFlowResult {
  composeState: ComposeState;
  isComposing: boolean;
  startCompose: (prefill?: Partial<Pick<ComposeState, 'to' | 'subject' | 'body'>>) => string;
  advanceCompose: (input: string) => ComposeAdvanceResult;
  cancelCompose: () => void;
}

export type ComposeAdvanceResult =
  | { done: false; prompt: string }
  | { done: true; to: string; subject: string; body: string }
  | { cancelled: true; prompt: string };

const INITIAL: ComposeState = { step: 'idle', to: '', subject: '', body: '' };

export function useComposeFlow(): ComposeFlowResult {
  const [composeState, setComposeState] = useState<ComposeState>(INITIAL);

  const isComposing = composeState.step !== 'idle';

  const startCompose = useCallback(
    (prefill?: Partial<Pick<ComposeState, 'to' | 'subject' | 'body'>>): string => {
      const next: ComposeState = {
        step: 'to',
        to: prefill?.to ?? '',
        subject: prefill?.subject ?? '',
        body: prefill?.body ?? '',
      };

      // Skip steps that are already filled
      if (next.to) {
        if (next.subject) {
          if (next.body) {
            next.step = 'confirm';
            setComposeState(next);
            return confirmPrompt(next);
          }
          next.step = 'body';
          setComposeState(next);
          return 'What should the email say?';
        }
        next.step = 'subject';
        setComposeState(next);
        return 'What\'s the subject?';
      }

      setComposeState(next);
      return 'Who should I send it to?';
    },
    [],
  );

  const advanceCompose = useCallback(
    (input: string): ComposeAdvanceResult => {
      const trimmed = input.trim();
      const lower = trimmed.toLowerCase();

      // Cancel at any step
      if (lower === 'cancel' || lower === 'cancel email' || lower === 'never mind') {
        setComposeState(INITIAL);
        return { cancelled: true, prompt: 'Email cancelled.' };
      }

      setComposeState((prev) => {
        switch (prev.step) {
          case 'to':
            return { ...prev, to: trimmed, step: 'subject' };
          case 'subject':
            return { ...prev, subject: trimmed, step: 'body' };
          case 'body':
            return { ...prev, body: trimmed, step: 'confirm' };
          case 'confirm':
            // handled below
            return prev;
          default:
            return prev;
        }
      });

      // Compute what to return synchronously based on current step
      switch (composeState.step) {
        case 'to':
          return { done: false, prompt: 'Got it. What\'s the subject?' };
        case 'subject':
          return { done: false, prompt: 'What should the email say?' };
        case 'body': {
          const draft = { ...composeState, body: trimmed };
          return {
            done: false,
            prompt: confirmPrompt(draft),
          };
        }
        case 'confirm': {
          if (lower === 'send' || lower === 'yes' || lower === 'send it') {
            setComposeState(INITIAL);
            return {
              done: true,
              to: composeState.to,
              subject: composeState.subject,
              body: composeState.body,
            };
          }
          if (lower === 'edit' || lower === 'change' || lower === 'no') {
            setComposeState((prev) => ({ ...prev, step: 'to' }));
            return { done: false, prompt: 'Sure — who should I send it to?' };
          }
          return {
            done: false,
            prompt: 'Say "send" to send, "edit" to change something, or "cancel" to cancel.',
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

  return { composeState, isComposing, startCompose, advanceCompose, cancelCompose };
}

function confirmPrompt(state: Partial<ComposeState>): string {
  const body = state.body ? ` Message: "${state.body}".` : '';
  return `Ready to send. To: ${state.to}. Subject: "${state.subject}".${body} Triple-tap to send, say "edit" to change, or "cancel" to cancel.`;
}
