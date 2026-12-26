import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { AppState } from 'react-native';
import { ai } from './ai/client';
import { manageSubscription, PAYWALL_ENABLED } from './billing/subscription';
import { authStore, getAccountId, signOut } from './auth/google';
import { Assistant } from './brain/assistant';
import { Conversation, DOUBLE_TAP_MS } from './brain/conversation';
import { type DraftStore, secureDraftStore } from './brain/draftStore';
import { type PendingSendStore, securePendingSendStore } from './brain/pendingSend';
import { SendSignal } from './brain/sendSignal';
import { memorySpellings, type SpellingMemory } from './brain/spelling';
import { memoryStyle, type StyleMemory } from './brain/compose';
import { gmail } from './gmail/api';
import { cachedContact, findContacts, knownNames, rememberContact, selfNameHints } from './gmail/contacts';
import { onboardedStore, resetOnboarded } from './lib/onboarding';
import { deleteKey, KEYS, readKey, readKeyState, wipeAll, writeKey } from './lib/secure';
import { createStore } from './lib/store';
import { spokenVersion } from './lib/version';
import { closeSettings, openSettings, settingsStore } from './settingsScreen';
import { releaseAudioSessionSoon, restoreAudioSessionAfterInterruption } from './voice/audioSession';
import { cues, setCueSettings } from './voice/cues';
import { listener } from './voice/listener';
import { chooseVoice, currentVoiceId, previousVoiceId, faster, installedVoices, loadVoiceSettings, nextVoice, previewVoice, slower } from './voice/settings';
import { speaker } from './voice/speaker';
import { isVoiceOverEnabled, waitForVoiceOverSilence } from './voice/voiceover';

// Wires the real Gmail, AI, voice and storage into the assistant and the
// conversation loop. Tests build the same objects with fakes instead.

// One copy of "read in full or main point first", for voice and the screen.
export const readInFullStore = createStore(false);
readKey(KEYS.readInFull).then((v) => { readInFullStore.set(v === 'yes'); }).catch(() => {});
function saveReadInFull(full: boolean): Promise<void> {
  readInFullStore.set(full);
  return writeKey(KEYS.readInFull, full ? 'yes' : 'no').then(() => {});
}

// Optional processing sound while waiting (off by default), for voice and Settings.
export const processingSoundStore = createStore(false);
readKey(KEYS.processingSound).then((v) => {
  const on = v === 'yes';
  processingSoundStore.set(on);
  setCueSettings({ processingSound: on });
}).catch(() => {});
export function setProcessingSound(on: boolean): Promise<void> {
  processingSoundStore.set(on);
  setCueSettings({ processingSound: on });
  return writeKey(KEYS.processingSound, on ? 'yes' : 'no').then(() => {});
}

// Haptics (on by default), for voice and Settings.
export const hapticsStore = createStore(true);
let hapticsChoices = 0;
let hapticsRetry: { remove(): void } | null = null;
function applyHaptics(on: boolean): void {
  hapticsChoices += 1;
  // What's applied now is newer than anything a retry could read.
  hapticsRetry?.remove();
  hapticsRetry = null;
  hapticsStore.set(on);
  setCueSettings({ haptics: on });
}
export function setHaptics(on: boolean): Promise<void> {
  applyHaptics(on);
  return writeKey(KEYS.haptics, on ? 'yes' : 'no').then(() => {});
}
// "Try the haptics" in Settings.
export const hapticSample = {
  canFeel: () => cues.canFeel(),
  play: (after: Promise<unknown>) => cues.sample(after),
  stop: () => cues.stopSample(),
};
// Read at launch. A keychain that won't answer (the phone is locked) hasn't
// said anything, so it's asked again when the app is next in front. A read
// that finishes after they've chosen is out of date.
export async function loadHaptics(): Promise<void> {
  const before = hapticsChoices;
  const saved = await readKeyState(KEYS.haptics);
  if (saved.ok) {
    if (hapticsChoices === before) applyHaptics(saved.value !== 'no');
  } else {
    hapticsRetry ??= AppState.addEventListener('change', (state) => {
      if (state === 'active') void loadHaptics();
    });
  }
}

// How much of the introduction they've heard. Until the keychain answers they
// count as knowing it all, so nobody is taught twice.
let introStage = 2;
readKey(KEYS.intro).then((v) => { introStage = Number(v) || 0; }).catch(() => {});
const intro = {
  stage: () => introStage,
  reached: (stage: number) => {
    if (stage <= introStage) return;
    introStage = stage;
    void writeKey(KEYS.intro, String(stage));
  },
};

// The choice made on screen. The assistant remembers what it was last told out
// loud and would prefer that to the stored value, so make it forget.
export function setReadInFull(full: boolean): Promise<void> {
  assistant.forgetReadingChoice();
  return saveReadInFull(full);
}

// The only owner of send haptics. The spoken receipt comes from the same
// accepted event, through the assistant's turn.
export const sendSignal = new SendSignal({
  begin: () => cues.sendBegin(),
  pulse: () => cues.sendPulse(),
  success: () => cues.success(),
  attention: (status) => cues.attention(status),
  cancel: () => cues.sendCancel(),
});

// Spellings of names they've given Tyto, kept in the keychain between launches.
// Erased with everything else by "delete my data" (KEYS.spellings).
const saveSpellings = (all: Record<string, string>) => { void writeKey(KEYS.spellings, JSON.stringify(all)); };
let spellingStore: SpellingMemory = memorySpellings({}, saveSpellings);
readKey(KEYS.spellings)
  .then((v) => {
    if (v) spellingStore = memorySpellings(JSON.parse(v), saveSpellings);
  })
  .catch(() => {});
const spellings: SpellingMemory = {
  get: (heard) => spellingStore.get(heard),
  set: (heard, spelled) => spellingStore.set(heard, spelled),
  words: () => spellingStore.words(),
};

// How they've told Tyto they like to write, in their words. Kept in the
// keychain and erased by "delete my data" (KEYS.writingStyle).
const saveStyle = (all: string[]) => { void writeKey(KEYS.writingStyle, JSON.stringify(all)); };
let styleStore: StyleMemory = memoryStyle([], saveStyle);
readKey(KEYS.writingStyle)
  .then((v) => {
    const notes = v ? JSON.parse(v) : [];
    if (Array.isArray(notes)) styleStore = memoryStyle(notes.filter((n): n is string => typeof n === 'string'), saveStyle);
  })
  .catch(() => {});
const style: StyleMemory = { notes: () => styleStore.notes(), add: (n) => styleStore.add(n) };

// Names they've spelled and how they like to write are one person's.
function forgetPersonal(): void {
  spellingStore = memorySpellings({}, saveSpellings);
  styleStore = memoryStyle([], saveStyle);
}

// The keychain as one assistant may use it. A reply that arrives after someone
// else has signed in belongs to nobody: it must not save the last person's
// draft under the new account, or clear the new account's records.
interface Scope { live: boolean }
let scope: Scope = { live: true };
function scopedStores(mine: Scope): { drafts: DraftStore; pendingSend: PendingSendStore } {
  return {
    drafts: {
      get: async (id) => (mine.live ? secureDraftStore.get(id) : null),
      set: async (id, draft) => {
        if (!mine.live) throw new Error('signed out');
        await secureDraftStore.set(id, draft);
      },
      clear: async () => { if (mine.live) await secureDraftStore.clear(); },
    },
    pendingSend: {
      get: async (id) => (mine.live ? securePendingSendStore.get(id) : null),
      set: async (record) => { if (mine.live) await securePendingSendStore.set(record); },
      clear: async (id) => { if (mine.live) await securePendingSendStore.clear(id); },
    },
  };
}

// Leaving an account, the same way whether it was said or pressed. The scope is
// closed first so a late reply can't write the old draft back.
async function signOutScope(mine: Scope): Promise<void> {
  mine.live = false;
  await signOut();
  resetSession();
}

async function eraseScope(mine: Scope): Promise<void> {
  mine.live = false;
  // Before signing out, which is what brings up the setup screen: it decides on
  // sight whether this is someone coming back or someone starting over.
  onboardedStore.set(false);
  await signOut();
  await wipeAll();
  readInFullStore.set(false);
  processingSoundStore.set(false);
  setCueSettings({ processingSound: false });
  applyHaptics(true);
  introStage = 0;
  forgetPersonal();
  await loadVoiceSettings();
  await resetOnboarded();
  resetSession();
}

export const signOutOfGmail = () => signOutScope(scope);
export const deleteMyData = () => eraseScope(scope);
// Empty when Gmail can't be asked, so the screen shows nothing rather than a guess.
export const connectedAddress = () => gmail.myAddress().catch(() => '');

function makeAssistant(): Assistant {
  scope.live = false;
  const mine: Scope = { live: true };
  scope = mine;
  const next = new Assistant({
    spellings,
    style,
    mail: gmail,
    ai,
    contacts: {
      find: (name, hint) => findContacts(gmail, name, hint),
      cached: cachedContact,
      remember: rememberContact,
    },
    voice: { faster, slower, nextVoice, installed: installedVoices, current: currentVoiceId, previous: previousVoiceId, preview: previewVoice, choose: chooseVoice },
    settings: { open: () => openSettings('voice'), close: closeSettings, isOpen: () => settingsStore.get().open },
    intro,
    reading: {
      inFull: () => readInFullStore.get(),
      setInFull: saveReadInFull,
    },
    cues: {
      processingSound: () => processingSoundStore.get(),
      setProcessingSound,
    },
    haptics: {
      enabled: () => hapticsStore.get(),
      setEnabled: setHaptics,
    },
    account: {
      canModify: () => authStore.get().canModify,
      id: getAccountId,
      signOut: () => signOutScope(mine),
      manageSubscription,
      subscriptionsOn: () => PAYWALL_ENABLED,
      deleteEverything: () => eraseScope(mine),
    },
    ...scopedStores(mine),
    version: spokenVersion,
    // A fresh scope per assistant: a late answer meant for a signed-out
    // account can't reach the screen or the haptics.
    onSendEvent: sendSignal.newScope(),
  });
  // An unconfirmed send from an earlier run should show as soon as it's known.
  next.loadPendingSend().then(() => conversation.refresh()).catch(() => {});
  return next;
}

let assistant = makeAssistant();
// Names from past emails and the signed-in address, so the recognizer hears
// "Manu" or "Yansouni" instead of "mama" or "sony".
let nameHints: string[] = [];
const refreshNameHints = () =>
  Promise.all([knownNames().catch(() => []), gmail.myAddress().catch(() => '')])
    .then(([known, me]) => {
      nameHints = Array.from(new Set([...selfNameHints(me), ...known])).slice(0, 50);
    })
    .catch(() => {});

// A new account (or a wiped one) starts with a clean slate.
export function resetSession(): void {
  gmail.forgetAccount();
  assistant = makeAssistant();
  nameHints = [];
  conversation.refresh();
}

// Whose mail the assistant holds. Signing in again as the same person (an
// expired sign-in) keeps an open draft; a different account must not inherit
// the last one's draft, open email or remembered names.
let currentAccount: Promise<string | null> = getAccountId().catch(() => null);
export async function adoptAccount(): Promise<void> {
  const before = await currentAccount;
  const now = await getAccountId().catch(() => null);
  currentAccount = Promise.resolve(now);
  if (now === before) return;
  // Also when the last account is unknown: the names could be anyone's, and
  // they are looked up again when needed.
  forgetPersonal();
  await Promise.all([KEYS.contacts, KEYS.spellings, KEYS.writingStyle].map(deleteKey));
  resetSession();
}

const KEEP_AWAKE_TAG = 'tyto-conversation';

export const conversation = new Conversation({
  doubleTapMs: DOUBLE_TAP_MS,
  speaker,
  listener,
  cues: {
    ...cues,
    beforeSpeak: () => waitForVoiceOverSilence(),
    beforeListen: () => waitForVoiceOverSilence(),
  },
  brain: {
    opener: (resumed) => {
      refreshNameHints();
      return assistant.opener(resumed);
    },
    advance: (wanted) => assistant.advance(wanted),
    onPartial: (text) => assistant.onPartial(text),
    handle: (text, meta) => assistant.handle(text, meta),
    onSilence: (n) => assistant.onSilence(n),
    hints: () => [...assistant.hints(), ...nameHints],
    onSessionEnd: () => assistant.onSessionEnd(),
    onSpoken: (outcome) => assistant.onSpoken(outcome),
    onOwnLine: (say) => assistant.onOwnLine(say),
    goHome: (partial) => assistant.goHome(partial),
    view: () => assistant.view(),
    onCommand: () => sendSignal.acknowledge(),
  },
  releaseAudio: releaseAudioSessionSoon,
  restoreAudio: restoreAudioSessionAfterInterruption,
  // Hands-free echo-guarded voice barge-in runs only when VoiceOver is off so
  // playAndRecord voice-processing never interferes with VoiceOver speech.
  bargeInEnabled: async () => !(await isVoiceOverEnabled()),
  isVoiceOverRunning: () => isVoiceOverEnabled(),
  // A blind user can go minutes without touching the screen mid-email;
  // auto-lock would kill the mic.
  keepAwake: {
    on: () => { activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {}); },
    off: () => { deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {}); },
  },
});
