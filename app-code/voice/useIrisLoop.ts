import { useState, useCallback, useRef, useEffect, MutableRefObject } from 'react';
import { AccessibilityInfo, AppState as RNAppState } from 'react-native';
import * as Haptics from 'expo-haptics';
import { AppState } from '../design/tokens';
import { useSpeech } from './useSpeech';
import { useSpeechRecognition } from './useSpeechRecognition';
import { useAudioRecorder } from './useAudioRecorder';
import { useVoiceSettings } from './useVoiceSettings';
import { useVoiceOver } from './useVoiceOver';
import { useComposeFlow } from './useComposeFlow';
import { useGmail } from '../gmail/useGmail';
import { useGoogleAuth } from '../auth/useGoogleAuth';
import { EmailSummary, parseFromName, clearSendDebug } from '../gmail/gmailClient';
import { clearContactCache } from '../gmail/contactCache';
import { parseIntent, parseIntentFromAudio, localMatch, resetAiBudget, Intent } from '../ai/intentParser';
import { track } from '../analytics/analytics';
import { safeEffect } from '../ui/ErrorBoundary';
import { restartOnboarding } from '../ui/OnboardingFlow';

// How many unread we fetch + read out in the inbox scan. "Read my emails" goes
// through all unread, but a huge inbox would turn into a multi-minute monologue,
// so we cap the spoken list here and tell the user how many more are waiting.
const SCAN_MAX = 25;

// Keep the screen awake while a conversation is active. A blind user mid-email
// doesn't touch the screen for minutes at a time — without this, iOS auto-locks
// and kills the mic + conversation mid-sentence. The native module ships inside
// every Expo build (the `expo` package depends on expo-keep-awake), but lazy-
// require so an OTA landing on an unexpected binary degrades to a no-op
// instead of crashing the bundle.
let keepAwakeMod: any = null;
try { keepAwakeMod = require('expo-keep-awake'); } catch {}
const KEEP_AWAKE_TAG = 'tyto-conversation';
function keepAwakeOn() {
  try { keepAwakeMod?.activateKeepAwakeAsync?.(KEEP_AWAKE_TAG)?.catch?.(() => {}); } catch {}
}
function keepAwakeOff() {
  try { keepAwakeMod?.deactivateKeepAwake?.(KEEP_AWAKE_TAG)?.catch?.(() => {}); } catch {}
}

export interface TytoLoopState {
  appState: AppState;
  transcript: string;
  response: string;
  voiceAmplitudeRef: MutableRefObject<number>;
}

export interface TytoLoopActions {
  handlePressIn: () => void;
  handlePressOut: () => void;
  // VoiceOver-compatible tap. Touch users get onPressIn/onPressOut for
  // hold-to-talk; VoiceOver users get onPress (double-tap activation).
  // handleTap de-dupes by checking whether handlePressIn just fired.
  handleTap: () => void;
}

export interface TytoLoopOptions {
  // Skip the auto-fired "Hey, I'm Tyto. Hold to speak." that normally plays
  // 800ms after mount. Set true on the first MainApp render right after onboarding
  // completes — the user just heard the closing line and doesn't need a duplicate.
  suppressOpeningGreeting?: boolean;
}

export function useTytoLoop(options: TytoLoopOptions = {}): TytoLoopState & TytoLoopActions {
  const [appState, setAppState] = useState<AppState>('idle');
  const [transcript, setTranscript] = useState('');
  const [response, setResponse] = useState('');
  const processingRef = useRef(false);
  // Normalized 0-1 voice amplitude read by ParticleField on every animation frame.
  const voiceAmplitudeRef = useRef(0);

  // Mirrors appState so press handlers always read the current value.
  // Also updated synchronously inside tyto() to close the race window
  // between setAppState('speaking') and the useEffect flush.
  const appStateRef = useRef<AppState>('idle');

  // Set true the moment recording starts — before async setup resolves —
  // so handlePressOut doesn't discard the recording while isRecording is still false.
  const recordingInitiatedRef = useRef(false);

  // Timestamp of last STT/recording start. Used to suppress grip-slip false errors:
  // if STT fires an error within ~500ms of starting, the user almost certainly
  // didn't speak — it was an accidental brief press while readjusting grip.
  const listenStartRef = useRef(0);

  // Timestamp of the last physical touch (onPressIn/onPressOut). VoiceOver fires
  // ONLY onPress on its double-tap — never onPressIn/onPressOut — so a recent
  // finger-down means the trailing onPress is a touch-user duplicate that
  // handleTap must ignore. This was previously overloaded onto listenStartRef,
  // which isn't set on the first-tap-starts-conversation branch (nor refreshed
  // during a long hold), so the de-dup leaked: a sighted tap could cut off the
  // very "Ready when you are" that handlePressIn had just started.
  const lastTouchAtRef = useRef(0);

  // ─── Silence watchdog for auto-listen ────────────────────────────────────
  // iOS's built-in end-of-speech detection feels unnaturally long (~1.5-2s).
  // We poll the mic volume and stop STT once the user has spoken AND been
  // silent for SILENCE_AFTER_SPEECH_MS — gives a snappier "I'm done" feel.
  const SILENCE_AFTER_SPEECH_MS = 800;     // silence to consider speech ended
  const SILENCE_BEFORE_SPEECH_MS = 5000;   // max wait if user never spoke
  const SILENCE_POLL_MS = 60;
  const SILENCE_VOLUME_THRESHOLD = 0.08;
  const silenceTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopSilenceWatchdog = () => {
    if (silenceTimerRef.current) {
      clearInterval(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  };

  // Conversation context for follow-up questions
  const lastUserTextRef = useRef('');
  const lastResponseRef = useRef('');

  // Tracks the previous gmail status so we can detect the disconnected → connected
  // transition (i.e. the user just finished a re-auth flow) and resume the
  // conversation automatically.
  const prevGmailStatusRef = useRef<string>('unknown');

  const lastEmailsRef = useRef<EmailSummary[]>([]);
  const currentEmailIdxRef = useRef(0);
  // Full (un-summarized) body of the email last read aloud, plus its sender, so
  // "read it in full" can replay the whole thing without re-fetching the thread.
  // Cleared implicitly by being overwritten on the next read.
  const lastFullBodyRef = useRef('');
  const lastFullMetaRef = useRef<{ from: string; subject: string } | null>(null);
  // True unread total from the last "read my emails" — the fetched list is
  // capped, so we keep the real count to stay honest in the overview and at
  // the end of triage navigation.
  const lastUnreadTotalRef = useRef(0);
  // Triage mode: when true, we're scanning the inbox one-by-one. Commands like
  // "open" / "reply" resolve against the current email (lastEmailsRef[idx])
  // instead of needing an explicit name. Exit on goodbye / start a fresh action.
  const triagingRef = useRef(false);

  const { speak, stop: stopSpeech } = useSpeech();
  const { speed, voiceId, faster, slower, cycleVoice } = useVoiceSettings();
  const { isActiveRef: voiceOverRef } = useVoiceOver();
  const { readEmails, readEmailThread, readLatest, sendNewEmail, replyToLatest, replyToEmail, findLatestFrom } = useGmail();
  const { connect: connectGmail, disconnect: disconnectGmail, status: gmailStatus } = useGoogleAuth();

  // "Delete my data" is destructive — it must never fire off a misheard
  // command. The intent only ARMS this flag; the actual wipe needs an explicit
  // yes on the next turn.
  const pendingDeleteRef = useRef(false);

  const VO_ANNOUNCEMENTS: Partial<Record<AppState, string>> = {
    listening: 'Listening',
    processing: 'Processing your request',
    error: "Sorry, I didn't catch that",
  };

  useEffect(() => safeEffect('useTytoLoop.appStateSync', () => {
    appStateRef.current = appState;
    if (voiceOverRef.current) {
      const msg = VO_ANNOUNCEMENTS[appState];
      if (msg) AccessibilityInfo.announceForAccessibility(msg);
    }
  // voiceOverRef is a stable ref — intentionally omitted from deps
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [appState]);
  const { isComposing, startCompose, advanceCompose, cancelCompose, restoreDraft } = useComposeFlow();
  const { startRecording, stopRecording } = useAudioRecorder();
  const { start: startSTT, stop: stopSTT, isAvailable: isSTTAvailable, volumeRef: sttVolumeRef } =
    useSpeechRecognition(handleSTTResult, handleSTTError);

  // Silence watchdog implementation — needs stopSTT + sttVolumeRef, so defined
  // here after useSpeechRecognition. Refs are declared earlier.
  const startSilenceWatchdog = () => {
    const startedAt = Date.now();
    let hasSpoken = false;
    let lastSpokeAt = startedAt;
    stopSilenceWatchdog();
    silenceTimerRef.current = setInterval(() => {
      const now = Date.now();
      const vol = sttVolumeRef.current ?? 0;
      if (vol > SILENCE_VOLUME_THRESHOLD) {
        hasSpoken = true;
        lastSpokeAt = now;
        return;
      }
      // Speech has ended → stop quickly so the UX feels responsive.
      if (hasSpoken && now - lastSpokeAt > SILENCE_AFTER_SPEECH_MS) {
        stopSilenceWatchdog();
        try { stopSTT(); } catch {}
        return;
      }
      // User never spoke → give up after the longer ceiling.
      if (!hasSpoken && now - startedAt > SILENCE_BEFORE_SPEECH_MS) {
        stopSilenceWatchdog();
        try { stopSTT(); } catch {}
      }
    }, SILENCE_POLL_MS);
  };

  // Non-verbal "I'm thinking" signal. Used in place of interim phrases like
  // "One moment, drafting…" so the subsequent real response (the recap)
  // doesn't race with an in-flight Speech.speak() — that race was
  // intermittently swallowing the recap entirely.
  const thinkingPulse = () => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
  };

  // ─── Core speak helper ────────────────────────────────────────────────────
  // "Sending…" / "Sending your reply…" are kept here because they DO precede
  // real responses but the await is short enough not to cause races AND the
  // user wants to hear that the send is in flight.
  const INTERIM_PHRASES = new Set(['Sending…', 'Sending your reply…']);

  // Track whether we're in auto-listen mode so press handlers can behave
  // differently (don't restart STT, allow tap-to-end).
  const autoListenRef = useRef(false);
  // Conversation-active mode: once the user has tapped to start the conversation,
  // every Tyto response auto-re-opens the mic. Exit via "stop"/"goodbye" intent
  // or app backgrounding. Default false until first tap on idle.
  const conversationActiveRef = useRef(false);
  // True after the user's very first conversation this launch — the opener
  // includes a starter suggestion the first time, then gets out of the way.
  const hasStartedConversationRef = useRef(false);
  // Single place conversation mode flips on/off so the screen keep-awake can
  // never drift out of sync with it (locked screen mid-email = dead mic).
  const setConversationActive = (on: boolean) => {
    conversationActiveRef.current = on;
    if (on) keepAwakeOn(); else keepAwakeOff();
  };

  interface TytoOpts {
    autoListen?: boolean;     // Force auto-listen for this utterance (overrides conversation mode)
    suppressHint?: boolean;   // Skip the "Hold to speak" closing
    endConversation?: boolean; // After speaking, exit conversation mode (mic stays closed)
    listenCue?: boolean;      // Speak an audible "Listening" cue before opening the mic (default true). Set false when the utterance itself already says it's listening.
  }

  const tyto = useCallback(
    (text: string, nextState: AppState = 'idle', onDone?: () => void, opts?: TytoOpts) => {
      lastResponseRef.current = text;
      setResponse(text);
      setAppState('speaking');
      // Sync the ref immediately so handlePressIn sees 'speaking' before
      // the useEffect flush — closes the mic-gating race window.
      appStateRef.current = 'speaking';
      const isInterim = INTERIM_PHRASES.has(text);
      // In conversation-active mode, the default is auto-listen — every Tyto
      // response re-opens the mic. Caller can force on via opts.autoListen, or
      // explicitly end the conversation via opts.endConversation.
      const willAutoListen =
        !opts?.endConversation &&
        !isInterim &&
        (opts?.autoListen || conversationActiveRef.current);
      // No "Hold to speak" hint when auto-listening or for interim phrases.
      const sayHint = !willAutoListen && !opts?.suppressHint && !isInterim;
      const finish = () => {
        if (opts?.endConversation) {
          setConversationActive(false);
        }
        if (willAutoListen) {
          autoListenRef.current = true;
          setAppState('listening');
          appStateRef.current = 'listening';
          processingRef.current = false;
          setTranscript('');
          const openMic = () => {
            // Time grip-slip suppression from the moment the mic truly opens.
            listenStartRef.current = Date.now();
            if (isSTTAvailable) {
              startSTT();
              startSilenceWatchdog();
            }
          };
          if (isSTTAvailable && opts?.listenCue !== false) {
            // Audible "your turn" cue. Without VoiceOver, the haptic alone left
            // users unsure when to talk (a blind tester couldn't tell the mic
            // was open). Spoken BEFORE the mic opens so it can't bleed into the
            // recognizer — and it re-asserts the speaker route right before we
            // listen, reinforcing the earpiece fix.
            speak('Listening.', { speed, voice: voiceId, onDone: openMic });
          } else {
            openMic();
          }
          onDone?.();
          return;
        }
        autoListenRef.current = false;
        setAppState(nextState);
        appStateRef.current = nextState;
        processingRef.current = false;
        onDone?.();
      };
      // Speak the actual message first; on completion either auto-listen
      // (compose flow) or speak the "Hold to speak" hint as a separate utterance.
      speak(text, {
        speed,
        voice: voiceId,
        onDone: () => {
          if (!sayHint) { finish(); return; }
          setTimeout(() => {
            const hint = voiceOverRef.current
              ? 'Double tap to start a conversation.'
              : 'Tap to start a conversation.';
            speak(hint, { speed, voice: voiceId, onDone: finish });
          }, 600);
        },
      });
    },
    [speak, speed, voiceId, isSTTAvailable, startSTT],
  );

  // Start conversation mode (shared by touch + VoiceOver paths). First time
  // each launch, the opener suggests a starting command so a new user is never
  // staring into silence wondering what to say; after that it stays short.
  const beginConversation = useCallback(() => {
    setConversationActive(true);
    // Fresh conversation — reset the per-session Sonnet budget so the user
    // gets full draft quality on this conversation.
    resetAiBudget();
    const opener = hasStartedConversationRef.current
      ? "I'm listening — go ahead."
      : "I'm listening. Try 'read my emails', or just ask.";
    hasStartedConversationRef.current = true;
    // Opener already says "I'm listening", so skip the generic cue (no echo).
    tyto(opener, 'idle', undefined, { autoListen: true, listenCue: false });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tyto]);

  // ─── Opening greeting ────────────────────────────────────────────────────
  useEffect(() => safeEffect('useTytoLoop.openingGreeting', () => {
    if (options.suppressOpeningGreeting) return;
    const timer = setTimeout(() => {
      // The greeting already says "Tap to start a conversation," so suppress the
      // auto-appended hint — otherwise the CTA is spoken twice, ~600ms apart.
      const opener = voiceOverRef.current
        ? "Hey, I'm Tyto. Double tap to start a conversation."
        : "Hey, I'm Tyto. Tap to start a conversation.";
      tyto(opener, 'idle', undefined, { suppressHint: true });
    }, 800);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  // ─── Auto-resume after Gmail reconnect ──────────────────────────────────
  // When the user kicks off a re-auth via "connect Gmail", we end the
  // conversation so the OAuth browser flow isn't fighting auto-listen. Once
  // OAuth completes, gmailStatus flips from 'disconnected' → 'connected'.
  // Detect that transition and resume the conversation with a confirmation.
  useEffect(() => safeEffect('useTytoLoop.gmailStatusWatcher', () => {
    const prev = prevGmailStatusRef.current;
    prevGmailStatusRef.current = gmailStatus;
    // Only speak on the transition disconnected → connected (i.e. after a
    // successful re-auth). Skip the initial 'unknown' → anything transition
    // on app mount — that's just the auth state loading.
    if (prev === 'disconnected' && gmailStatus === 'connected') {
      setConversationActive(true);
      tyto("You're reconnected to Gmail. What would you like to do?", 'idle', undefined, { autoListen: true });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [gmailStatus]);

  // ─── App backgrounding ───────────────────────────────────────────────────
  // Leaving the app mid-conversation (home, app switcher, phone call, Siri)
  // used to strand the loop: STT died with the UI stuck on "listening", and the
  // next foreground looked frozen until a force-quit. Shut everything down
  // cleanly on background; the user comes back to a fresh idle and one tap
  // starts a new conversation. The OAuth browser hop is exempt by design —
  // connect_gmail already ends the conversation BEFORE opening the browser, so
  // this watcher sees idle + inactive and does nothing.
  useEffect(() => safeEffect('useTytoLoop.backgroundWatcher', () => {
    const sub = RNAppState.addEventListener('change', (status) => {
      if (status === 'active') return;
      if (!conversationActiveRef.current && appStateRef.current === 'idle') return;
      try { stopSpeech(); } catch {}
      stopSilenceWatchdog();
      try { stopSTT(); } catch {}
      setConversationActive(false);
      autoListenRef.current = false;
      processingRef.current = false;
      setAppState('idle');
      appStateRef.current = 'idle';
    });
    return () => sub.remove();
  // stopSpeech/stopSTT are stable for the app's lifetime
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  // ─── Triage helpers ──────────────────────────────────────────────────────
  // Truncate a subject to ~8 words for fast scanning.
  const shortSubject = (subj: string): string => {
    const cleaned = (subj || 'no subject').trim();
    const words = cleaned.split(/\s+/);
    if (words.length <= 8) return cleaned;
    return words.slice(0, 8).join(' ') + '…';
  };

  // One triage line: "From <sender>. <short subject>."
  const triageLine = (email: EmailSummary): string => {
    const name = parseFromName(email.from);
    return `From ${name}. ${shortSubject(email.subject)}.`;
  };

  // Inbox scan — summarize the first 3 unread (position, sender, subject), then
  // tell the user how many more are waiting and offer "continue" (hear the next
  // one) or "open" (read one in full). Reading all 25 fetched at once turned
  // into a long monologue; 3 is the breath-sized batch.
  const PREVIEW_COUNT = 3;
  const buildInboxScan = (emails: EmailSummary[], total?: number): string => {
    if (emails.length === 0) return "You're all caught up.";
    const fetched = emails.length;
    // Headline count is the true unread total; `emails` is just the slice we
    // fetched, so its length can under-report a large inbox.
    const count = total && total > fetched ? total : fetched;
    const intro = count === 1 ? 'You have 1 unread email.' : `You have ${count} unread emails.`;
    const top = emails.slice(0, PREVIEW_COUNT);
    const lines = top.map(
      (e, i) => `${i + 1}, from ${parseFromName(e.from)}, ${shortSubject(e.subject)}.`,
    );
    const remaining = count - top.length;
    const overflow = remaining > 0
      ? remaining === 1
        ? ' 1 more waiting.'
        : ` ${remaining} more waiting.`
      : '';
    let tail: string;
    if (top.length === 1) {
      tail = ' Say "open" to read it in full.';
    } else if (remaining > 0) {
      tail = ' Say "continue" to hear more, or a number to open one — like "open the second."';
    } else {
      tail = ' Say a number to open one — like "open the second."';
    }
    return `${intro} ${lines.join(' ')}${overflow}${tail}`;
  };

  // Announce the email at currentEmailIdxRef as a single triage line,
  // auto-listening for the next command.
  const announceCurrentTriage = useCallback(() => {
    const emails = lastEmailsRef.current;
    const idx = currentEmailIdxRef.current;
    const email = emails[idx];
    if (!email) {
      triagingRef.current = false;
      const total = lastUnreadTotalRef.current;
      const fetched = emails.length;
      // Don't claim "that's all 5" when we only fetched 5 of 40 — that's the
      // exact undercount we're fixing. Be honest about the loaded slice vs. the
      // real total.
      tyto(
        total > fetched
          ? `That's the last of the ${fetched} I pulled up — you have about ${total} unread in total. Say "read my emails" to refresh, or name a sender to narrow it down.`
          : `That's all ${fetched}.`,
      );
      return;
    }
    tyto(triageLine(email), 'idle', undefined, { autoListen: true });
  }, [tyto]);

  // Cache the full body + sender of the email just read so "read it in full"
  // can replay it without re-fetching, and return the spoken readback (which is
  // already the whole email).
  const stashFullRead = (res: {
    message: string;
    fullBody?: string;
    from?: string;
    subject?: string;
  }): string => {
    lastFullBodyRef.current = res.fullBody ?? '';
    lastFullMetaRef.current = res.from ? { from: res.from, subject: res.subject ?? '' } : null;
    return res.message;
  };

  // ─── Read a single email by index ────────────────────────────────────────
  const readEmailAtIndex = useCallback(async (idx: number) => {
    const emails = lastEmailsRef.current;
    if (!emails.length) {
      tyto("Say 'read my emails' first so I know what to open.");
      return;
    }
    if (idx < 0) {
      tyto('Already at the first email.');
      return;
    }
    if (idx >= emails.length) {
      tyto(`That's the last email. You have ${emails.length} in total.`);
      return;
    }
    currentEmailIdxRef.current = idx;
    thinkingPulse();
    const res = await readEmailThread(emails[idx].threadId);
    // Reads the whole email. Stay in triage so "next"/"reply"/another pick work.
    tyto(stashFullRead(res), 'idle', undefined, { autoListen: triagingRef.current });
  }, [readEmailThread, tyto]);

  // Erase everything Tyto stores on this phone: Google grant, contact
  // shortcuts, send diagnostics, and the onboarded flag (via
  // restartOnboarding, which also re-mounts the welcome tour). App Store
  // guideline 5.1.1-adjacent: users can fully exit by voice, no settings
  // screen needed.
  const wipeAllData = useCallback(async () => {
    try { await disconnectGmail(); } catch {}
    try { await clearContactCache(); } catch {}
    try { await clearSendDebug(); } catch {}
    tyto(
      "All done — I've signed you out and erased everything Tyto stored on this phone. I'll start fresh from the welcome tour.",
      'idle',
      () => { restartOnboarding(); },
      { endConversation: true, suppressHint: true },
    );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disconnectGmail, tyto]);

  // ─── Intent executor ─────────────────────────────────────────────────────
  const executeIntent = useCallback(
    async (intent: Intent) => {
      track('intent_executed', { action: intent.action });
      switch (intent.action) {
        case 'repeat':
          if (lastResponseRef.current) {
            tyto(lastResponseRef.current);
          } else {
            tyto("I haven't said anything yet.");
          }
          break;

        case 'help': {
          // Help is contextual: mid-triage the user needs triage moves, not the
          // full tour. (Compose help never reaches here — advanceCompose answers
          // it in-flow.)
          if (triagingRef.current) {
            tyto(
              'We\'re going through your inbox. Say "open" to hear the current email, "next" or "back" to move around, "reply" to answer it, or a number like "the third one" to jump. Say "read my emails" to rescan, or "goodbye" when you\'re done.',
              'idle',
              undefined,
              { autoListen: true },
            );
            break;
          }
          tyto(
            "Here's what I can do. Say 'read my emails' and I'll walk you through your unread — pick one by number or name and I'll read the whole thing. Say something like 'send Sarah an email about dinner' and I'll draft it; then you can say 'send', 'edit', 'read it back', or 'cancel'. Anytime, say 'faster', 'slower', or 'change voice' to tune how I sound, 'repeat' to hear me again, or 'goodbye' to finish.",
          );
          break;
        }

        case 'speak_faster': {
          const { message } = await faster();
          tyto(message);
          break;
        }

        case 'speak_slower': {
          const { message } = await slower();
          tyto(message);
          break;
        }

        case 'change_voice': {
          const { message } = await cycleVoice();
          tyto(message);
          break;
        }

        case 'read_emails': {
          const filter = intent.params.filter ?? 'unread';
          thinkingPulse();
          const { emails, total } = await readEmails(filter, SCAN_MAX);
          lastEmailsRef.current = emails;
          lastUnreadTotalRef.current = total;
          currentEmailIdxRef.current = 0;
          if (emails.length === 0) {
            triagingRef.current = false;
            tyto("You're all caught up.");
            break;
          }
          // Enter triage mode: read the whole unread list as a numbered scan,
          // then ask which to read in full.
          triagingRef.current = true;
          tyto(buildInboxScan(emails, total), 'idle', undefined, { autoListen: true });
          break;
        }

        case 'compose_email': {
          // Haptic pulse instead of an interim speech utterance — the latter
          // races with the readback and the recap sometimes never plays.
          thinkingPulse();
          const topicHint = [intent.params.subject, intent.params.body]
            .filter(Boolean)
            .join(' — ');
          const prompt = await startCompose({
            to: intent.params.to,
            topic: topicHint || undefined,
          });
          tyto(prompt, 'idle', undefined, { autoListen: true });
          break;
        }

        case 'reply_email': {
          // Every reply goes through the compose flow so the user hears the
          // draft and confirms before sending (direct-send skipped the
          // readback). When we can identify the email being replied to, we pass
          // it as `replyTo` so the send THREADS (In-Reply-To + threadId + "Re:"
          // subject) via replyToEmail(), instead of going out as a disconnected
          // new message with an AI-invented subject.
          const from = intent.params.from ?? '';
          const body = intent.params.body ?? '';

          // In triage mode, anaphoric references like "him/her/them/this"
          // — or no recipient at all — mean "the email currently on screen".
          // We already hold its EmailSummary, so reply straight into its thread.
          const isAnaphor = /^(him|her|them|this|this one|that)$/i.test(from.trim());
          if (triagingRef.current && (!from || isAnaphor)) {
            const currentEmail = lastEmailsRef.current[currentEmailIdxRef.current];
            if (!currentEmail) {
              tyto("I don't have an email queued. Say 'read my emails' first.", 'idle', undefined, { autoListen: true });
              break;
            }
            thinkingPulse();
            const prompt = await startCompose({ replyTo: currentEmail, topic: body || undefined });
            tyto(prompt, 'idle', undefined, { autoListen: true });
            break;
          }

          if (!from) {
            tyto('Who do you want to reply to?', 'idle', undefined, { autoListen: true });
            break;
          }

          // Named reply outside triage ("reply to sarah saying ..."). Find the
          // sender's most recent email so the reply threads into it; if there's
          // no prior email from them, fall back to a fresh compose.
          thinkingPulse();
          const target = await findLatestFrom(from);
          const prompt = target
            ? await startCompose({ replyTo: target, topic: body || undefined })
            : await startCompose({ to: from, topic: body || undefined });
          tyto(prompt, 'idle', undefined, { autoListen: true });
          break;
        }

        case 'connect_gmail': {
          // Always allow re-auth, even if status says 'connected' — tokens may
          // be stale or revoked (the status flag isn't a guarantee of validity).
          // End the conversation so auto-listen doesn't steal mic focus during
          // the OAuth browser flow. We'll auto-resume when the status watcher
          // sees the transition back to 'connected'.
          tyto(
            'Opening Gmail sign-in. Come back when you finish.',
            'idle',
            () => connectGmail(),
            { endConversation: true, suppressHint: true },
          );
          break;
        }

        case 'read_email': {
          // Param shapes:
          //   { latest: "true" } → fetch + read the most recent unread directly
          //   { from: "name" }   → fetch + read the most recent from this sender
          //   { index: "N" }     → read from the cached list at position N (full body)
          //   {}                 → open the CURRENT triage email (full body)
          if (intent.params.from || intent.params.latest === 'true') {
            thinkingPulse();
            const res = await readLatest({ from: intent.params.from });
            if (res.email) {
              lastEmailsRef.current = [res.email];
              currentEmailIdxRef.current = 0;
              triagingRef.current = true; // one-email "list" you can reply to
            }
            tyto(stashFullRead(res), 'idle', undefined, { autoListen: true });
          } else if (intent.params.index !== undefined) {
            await readEmailAtIndex(parseInt(intent.params.index, 10));
          } else {
            // "open it" / bare "yes" — read the CURRENT email in full
            await readEmailAtIndex(currentEmailIdxRef.current);
          }
          break;
        }

        case 'read_full': {
          // Replay the last-read email verbatim. We stash the cleaned full body
          // at read time, so this never re-hits the network.
          const body = lastFullBodyRef.current;
          if (!body) {
            tyto(
              "I don't have an email open to read. Say 'read my emails' first.",
              'idle',
              undefined,
              { autoListen: triagingRef.current },
            );
            break;
          }
          const meta = lastFullMetaRef.current;
          const lead = meta ? `Here's the full email from ${meta.from}. ` : "Here it is in full. ";
          tyto(`${lead}${body}`, 'idle', undefined, { autoListen: triagingRef.current });
          break;
        }

        case 'next_email': {
          // In triage: announce the next sender+subject (no body) — fast scan.
          // Outside triage: legacy behaviour, read the next email's full body.
          if (triagingRef.current) {
            currentEmailIdxRef.current += 1;
            announceCurrentTriage();
          } else {
            await readEmailAtIndex(currentEmailIdxRef.current + 1);
          }
          break;
        }

        case 'previous_email': {
          if (triagingRef.current) {
            if (currentEmailIdxRef.current <= 0) {
              tyto('Already at the first.', 'idle', undefined, { autoListen: true });
              break;
            }
            currentEmailIdxRef.current -= 1;
            announceCurrentTriage();
          } else {
            await readEmailAtIndex(currentEmailIdxRef.current - 1);
          }
          break;
        }

        case 'sign_out': {
          // Clears the Google grant; useGoogleAuth flips to 'disconnected' and
          // App.tsx routes to the Google sign-in step for a one-tap reconnect.
          tyto(
            "Signing you out of Gmail. Your emails are untouched — reconnect anytime from the sign-in screen.",
            'idle',
            () => { disconnectGmail(); },
            { endConversation: true, suppressHint: true },
          );
          break;
        }

        case 'delete_data': {
          pendingDeleteRef.current = true;
          tyto(
            "This signs me out and erases everything Tyto stored on this phone — your sign-in, contact shortcuts, and settings. Your actual emails are never touched. Say 'yes, delete it' to confirm, or anything else to keep things as they are.",
            'idle',
            undefined,
            { autoListen: true },
          );
          break;
        }

        case 'privacy': {
          tyto(
            "Here's how Tyto handles your data. I can read your unread email, and send messages only when you ask — I can't delete or change anything in your mailbox. Your Google sign-in stays on this phone, encrypted. The AI that drafts and summarizes only ever sees the one email you're working with, never your whole inbox, and nothing is sold or shared. To erase everything Tyto stores on this phone, just say 'delete my data'. The full policy is on our website.",
          );
          break;
        }

        case 'exit':
          // Close the conversation: speak a goodbye, then turn off auto-listen.
          tyto("Talk soon.", 'idle', undefined, { endConversation: true });
          break;

        case 'restart_onboarding': {
          // Speak a brief confirmation, then re-mount onboarding when the
          // speech ends so the welcome line doesn't overlap with this one.
          // restartOnboarding() clears SecureStore AND notifies App.tsx,
          // which flips its `onboarded` state to false and re-renders into
          // <OnboardingFlow>.
          tyto(
            "Starting the tour over.",
            'idle',
            () => { restartOnboarding(); },
            { endConversation: true, suppressHint: true },
          );
          break;
        }

        case 'greeting':
        default:
          tyto(intent.spoken_message);
      }
    },
    [readEmails, replyToLatest, replyToEmail, findLatestFrom, startCompose, connectGmail, disconnectGmail, gmailStatus, readEmailAtIndex, announceCurrentTriage, readLatest, tyto, faster, slower, cycleVoice],
  );

  // ─── Compose flow helper ──────────────────────────────────────────────────
  const handleComposeStep = useCallback(
    async (text: string) => {
      const result = await advanceCompose(text);
      if ('cancelled' in result) {
        cancelCompose();
        tyto(result.prompt);
        return;
      }
      if (result.done) {
        // Reply → thread it (replyToEmail sets In-Reply-To + threadId + "Re:").
        // Fresh compose → sendNewEmail. result.replyTo is non-null only for replies.
        tyto(result.replyTo ? 'Sending your reply…' : 'Sending…');
        const { message, ok } = result.replyTo
          ? await replyToEmail(result.replyTo, result.body)
          : await sendNewEmail(result.to, result.subject, result.body, result.toLabel);
        if (!ok) {
          // The send failed but the user's dictated draft is NOT lost — put it
          // back on the confirm step so one network blip doesn't cost them the
          // whole email (the exact failure Mike hit with the malformed-send bug).
          restoreDraft({
            to: result.to,
            toName: result.toLabel,
            subject: result.subject,
            body: result.body,
            replyTo: result.replyTo,
          });
          tyto(
            `${message} Don't worry — your draft is safe. Say "send" to try again, "edit" to change it, or "cancel" to discard.`,
            'idle',
            undefined,
            { autoListen: true },
          );
          return;
        }
        tyto(message);
        return;
      }
      // Stay in auto-listen mode for every compose step — no holds needed.
      tyto(result.prompt, 'idle', undefined, { autoListen: true });
    },
    [advanceCompose, cancelCompose, sendNewEmail, replyToEmail, restoreDraft, tyto],
  );

  // ─── Text input path ──────────────────────────────────────────────────────
  const handleTextInput = useCallback(
    async (text: string) => {
      if (processingRef.current) return;
      processingRef.current = true;
      lastUserTextRef.current = text;
      setTranscript(text);
      setAppState('processing');
      setResponse('');

      // Pending "delete my data" confirmation takes priority over everything —
      // it must consume exactly one turn, then disarm no matter the answer.
      if (pendingDeleteRef.current) {
        pendingDeleteRef.current = false;
        if (/\b(yes|yeah|yep|confirm|delete)\b/i.test(text)) { await wipeAllData(); return; }
        tyto("Okay — nothing was deleted. What next?", 'idle', undefined, { autoListen: true });
        return;
      }

      if (isComposing) { await handleComposeStep(text); return; }

      // Haptic instead of "One moment…" — same race risk with the response.
      thinkingPulse();

      const intent = await parseIntent(text, {
        lastUserText: lastUserTextRef.current,
        lastResponse: lastResponseRef.current,
      });
      await executeIntent(intent);
    },
    [isComposing, handleComposeStep, executeIntent, wipeAllData, tyto],
  );

  // ─── Audio input path ─────────────────────────────────────────────────────
  const handleAudioInput = useCallback(
    async (base64: string) => {
      if (processingRef.current) return;
      processingRef.current = true;
      setAppState('processing');
      setResponse('');

      // Haptic instead of "One moment…" — same race risk with the response.
      thinkingPulse();

      const result = await parseIntentFromAudio(base64, {
        lastUserText: lastUserTextRef.current,
        lastResponse: lastResponseRef.current,
      });

      if (result.transcript) {
        lastUserTextRef.current = result.transcript;
        setTranscript(result.transcript);
      }

      // Same delete-confirmation gate as the text path.
      if (pendingDeleteRef.current) {
        pendingDeleteRef.current = false;
        if (/\b(yes|yeah|yep|confirm|delete)\b/i.test(result.transcript ?? '')) { await wipeAllData(); return; }
        tyto("Okay — nothing was deleted. What next?", 'idle', undefined, { autoListen: true });
        return;
      }

      if (isComposing) { await handleComposeStep(result.transcript); return; }

      await executeIntent(result);
    },
    [isComposing, handleComposeStep, executeIntent, wipeAllData, tyto],
  );

  // ─── STT callbacks ───────────────────────────────────────────────────────
  function handleSTTResult(text: string) {
    // Clear auto-listen now that we have a result; the next prompt will re-arm it if needed.
    autoListenRef.current = false;
    stopSilenceWatchdog();
    handleTextInput(text);
  }

  function handleSTTError() {
    stopSilenceWatchdog();
    // Grip-slip suppression: if the press was way too brief to have spoken anything,
    // it was almost certainly an accidental release-and-regrip. Silently reset
    // instead of saying "didn't catch that" every time.
    const sinceStart = Date.now() - listenStartRef.current;
    if (sinceStart < 500) {
      processingRef.current = false;
      autoListenRef.current = false;
      setAppState('idle');
      appStateRef.current = 'idle';
      return;
    }
    // In compose auto-listen mode, an empty/error result usually means silence —
    // just stay in the flow without scolding the user. Re-prompt softly.
    if (autoListenRef.current) {
      processingRef.current = false;
      autoListenRef.current = false;
      setAppState('idle');
      appStateRef.current = 'idle';
      return;
    }
    track('error_occurred', { where: 'stt' });
    processingRef.current = false;
    setAppState('error');
    tyto("I didn't catch that. Try again.", 'idle');
  }

  // ─── Press handlers ───────────────────────────────────────────────────────
  // Behavior:
  // - Tap on 'idle' (conversation not active): start the conversation — say
  //   "Ready when you are" and auto-open the mic. After this, every Tyto
  //   response re-opens the mic automatically (conversation mode).
  // - Tap on 'speaking': interrupt Tyto, then re-open the mic if conversation
  //   is still active, otherwise go idle.
  // - Tap on 'listening' (auto): "I'm done — process now."
  const handlePressIn = useCallback(async () => {
    // Mark the physical touch so the trailing onPress (handleTap) de-dupes.
    lastTouchAtRef.current = Date.now();
    const state = appStateRef.current;

    if (state === 'speaking') {
      stopSpeech();
      processingRef.current = false;
      if (conversationActiveRef.current) {
        // Mid-conversation: re-open the mic immediately.
        autoListenRef.current = true;
        listenStartRef.current = Date.now();
        setAppState('listening');
        appStateRef.current = 'listening';
        if (isSTTAvailable) startSTT();
      } else {
        autoListenRef.current = false;
        setAppState('idle');
        appStateRef.current = 'idle';
      }
      return;
    }

    if (state === 'listening' && autoListenRef.current) {
      // Manual end of input during auto-listen.
      stopSilenceWatchdog();
      if (isSTTAvailable) stopSTT();
      return;
    }

    if (state !== 'idle' && state !== 'settings') return;

    // First tap on idle starts the conversation.
    if (!conversationActiveRef.current) {
      beginConversation();
      return;
    }

    // Conversation is somehow active but state is idle — open the mic.
    listenStartRef.current = Date.now();
    autoListenRef.current = true;
    setAppState('listening');
    setTranscript('');
    setResponse('');
    track('voice_command_started');
    if (isSTTAvailable) {
      startSTT();
    } else {
      recordingInitiatedRef.current = true;
      await startRecording();
    }
  }, [isSTTAvailable, startSTT, stopSTT, startRecording, stopSpeech, beginConversation]);

  const handlePressOut = useCallback(async () => {
    // onPressOut lands immediately before onPress; refresh the touch timestamp
    // so a long hold-to-talk (>1s) still de-dupes the trailing onPress.
    lastTouchAtRef.current = Date.now();
    const state = appStateRef.current;
    if (state !== 'listening') return;

    // Auto-listen mode handles its own end-of-input. Don't stop on release.
    if (autoListenRef.current) return;

    if (isSTTAvailable) {
      stopSTT();
      return;
    }

    if (!recordingInitiatedRef.current) return;
    recordingInitiatedRef.current = false;

    const result = await stopRecording();

    if (!result || result.durationMs < 500) {
      setAppState('idle');
      processingRef.current = false;
      return;
    }

    await handleAudioInput(result.base64);
  }, [isSTTAvailable, stopSTT, stopRecording, handleAudioInput]);

  // VoiceOver-compatible tap. VoiceOver intercepts onPressIn/onPressOut and
  // only fires onPress on its double-tap activation gesture. Without this,
  // VoiceOver users could not advance Tyto at all — the bug Mike + Holger
  // hit on AppleVis where they had to disable VoiceOver to use the app.
  //
  // Touch users fire onPressIn first; this de-dupes so onPress doesn't
  // double-trigger. VoiceOver users go straight through.
  const handleTap = useCallback(async () => {
    // A physical touch in the last second means onPressIn/onPressOut already
    // handled it; skip this onPress to avoid double-firing. VoiceOver's
    // double-tap fires ONLY onPress (no pressIn/Out), so lastTouchAtRef stays
    // stale there and VoiceOver users fall through correctly.
    if (Date.now() - lastTouchAtRef.current < 1000) return;

    const state = appStateRef.current;

    // Interrupt mid-speech.
    if (state === 'speaking') {
      stopSpeech();
      processingRef.current = false;
      autoListenRef.current = false;
      setAppState('idle');
      appStateRef.current = 'idle';
      return;
    }

    // End an active listen.
    if (state === 'listening') {
      stopSilenceWatchdog();
      if (isSTTAvailable) stopSTT();
      return;
    }

    // First tap starts the conversation. After that, auto-listen handles
    // everything — VoiceOver users don't need to keep tapping.
    if (!conversationActiveRef.current) {
      beginConversation();
      return;
    }

    // Conversation active but idle (e.g. silence watchdog ended STT, then
    // Tyto finished a no-op response). Re-arm the mic.
    if (state === 'idle' || state === 'settings') {
      listenStartRef.current = Date.now();
      autoListenRef.current = true;
      setAppState('listening');
      setTranscript('');
      setResponse('');
      if (isSTTAvailable) {
        startSTT();
        startSilenceWatchdog();
      }
    }
  }, [isSTTAvailable, startSTT, stopSTT, stopSpeech, beginConversation]);

  // Pump voiceAmplitudeRef so ParticleField reads amplitude every animation
  // frame without triggering re-renders. Listening = real mic volume.
  // Speaking/processing = synthetic signal until ElevenLabs metering is wired.
  useEffect(() => safeEffect('useTytoLoop.sttVolumePump', () => {
    // ── Listening: real microphone amplitude ──
    if (appState === 'listening' && isSTTAvailable) {
      const id = setInterval(() => {
        voiceAmplitudeRef.current = sttVolumeRef.current;
      }, 33);
      return () => { clearInterval(id); voiceAmplitudeRef.current = 0; };
    }

    // ── Speaking: synthetic speech cadence (syllable pulses + breath gaps) ──
    if (appState === 'speaking') {
      const t0 = Date.now();
      const id = setInterval(() => {
        const t = (Date.now() - t0) / 1000;
        const syllable = Math.abs(Math.sin(t * 2.5 + Math.sin(t * 0.7) * 1.5));
        const breath   = Math.max(0, Math.sin(t * 1.1));
        voiceAmplitudeRef.current = Math.min(1,
          0.5 + 0.35 * syllable + 0.12 * Math.sin(t * 7.3) * breath,
        );
      }, 33);
      return () => { clearInterval(id); voiceAmplitudeRef.current = 0; };
    }

    // ── Processing: gentle thinking pulse ──
    if (appState === 'processing') {
      const t0 = Date.now();
      const id = setInterval(() => {
        const t = (Date.now() - t0) / 1000;
        voiceAmplitudeRef.current = 0.2 + 0.12 * Math.sin(t * 1.2);
      }, 33);
      return () => { clearInterval(id); voiceAmplitudeRef.current = 0; };
    }

    // ── Idle / other: zero ──
    voiceAmplitudeRef.current = 0;
  }), [appState, isSTTAvailable, sttVolumeRef]);

  return {
    appState,
    transcript,
    response,
    voiceAmplitudeRef,
    handlePressIn,
    handlePressOut,
    handleTap,
  };
}
