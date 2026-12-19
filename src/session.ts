import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { ai } from './ai/client';
import { manageSubscription } from './billing/subscription';
import { authStore, signOut } from './auth/google';
import { Assistant } from './brain/assistant';
import { Conversation } from './brain/conversation';
import { gmail } from './gmail/api';
import { cachedContact, findContacts, knownNames, rememberContact } from './gmail/contacts';
import { resetOnboarded } from './lib/onboarding';
import { KEYS, readKey, wipeAll, writeKey } from './lib/secure';
import { remainingFrom } from './brain/references';
import { cues } from './voice/cues';
import { listener } from './voice/listener';
import { faster, loadVoiceSettings, nextVoice, slower } from './voice/settings';
import { speaker, spokenLineStore, wordBeatStore } from './voice/speaker';

// Wires the real Gmail, AI, voice and storage into the assistant and the
// conversation loop. Tests build the same objects with fakes instead.

let readInFull = false;
readKey(KEYS.readInFull).then((v) => { readInFull = v === 'yes'; }).catch(() => {});

// Which word of the current sentence group Tyto has reached, so "keep going"
// resumes at the sentence that was cut off. Only listens to the speaker.
let beatsAtLine = 0;
spokenLineStore.subscribe(() => { beatsAtLine = wordBeatStore.get(); });

function makeAssistant(): Assistant {
  return new Assistant({
    mail: gmail,
    ai,
    contacts: {
      find: (name, hint) => findContacts(gmail, name, hint),
      cached: cachedContact,
      remember: rememberContact,
    },
    voice: { faster, slower, nextVoice },
    reading: {
      inFull: () => readInFull,
      setInFull: (full) => {
        readInFull = full;
        return writeKey(KEYS.readInFull, full ? 'yes' : 'no');
      },
    },
    account: {
      canModify: () => authStore.get().canModify,
      signOut: async () => {
        await signOut();
        resetSession();
      },
      manageSubscription,
      deleteEverything: async () => {
        await signOut();
        await wipeAll();
        readInFull = false;
        await loadVoiceSettings();
        await resetOnboarded();
        resetSession();
      },
    },
  });
}

let assistant = makeAssistant();
// Names from past emails, so the recognizer hears "Manu", not "mama".
let nameHints: string[] = [];
const refreshNameHints = () => knownNames().then((n) => { nameHints = n; }).catch(() => {});

// A new account (or a wiped one) starts with a clean slate.
export function resetSession(): void {
  gmail.forgetAccount();
  assistant = makeAssistant();
  nameHints = [];
}

const KEEP_AWAKE_TAG = 'tyto-conversation';

export const conversation = new Conversation({
  speaker,
  listener,
  cues,
  brain: {
    opener: () => {
      refreshNameHints();
      return assistant.opener();
    },
    handle: (text) => assistant.handle(text),
    onSilence: (n) => assistant.onSilence(n),
    interrupted: () => assistant.interrupted(remainingFrom(spokenLineStore.get(), wordBeatStore.get() - beatsAtLine)),
    hints: () => [...assistant.hints(), ...nameHints],
  },
  // A blind user can go minutes without touching the screen mid-email;
  // auto-lock would kill the mic.
  keepAwake: {
    on: () => { activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {}); },
    off: () => { deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {}); },
  },
});
