import * as SecureStore from 'expo-secure-store';

// Every key Tyto writes. Names are unchanged from earlier builds so existing
// testers stay signed in and keep their settings.
export const KEYS = {
  accessToken: 'tyto_google_access_token',
  refreshToken: 'tyto_google_refresh_token',
  tokenExpiry: 'tyto_google_token_expiry',
  grantedScopes: 'tyto_google_scopes',
  idToken: 'tyto_google_id_token',
  onboarded: 'tyto_onboarded',
  voiceSpeed: 'tyto_voice_speed',
  voiceId: 'tyto_voice_id',
  contacts: 'tyto_contact_cache_v1',
  readInFull: 'tyto_read_in_full',
  pendingSend: 'tyto_pending_send_v1',
  draft: 'tyto_draft_v1',
  spellings: 'tyto_spellings_v1',
  // Writing preferences they've stated ("no exclamation marks").
  writingStyle: 'tyto_writing_style_v1',
  intro: 'tyto_intro_v1',
  processingSound: 'tyto_processing_sound_v1',
  haptics: 'tyto_haptics_v1',
} as const;

// Keys older builds wrote that "delete my data" must also remove.
// `tyto_first_use` is included while monetization is disabled so "delete my data"
// removes every key Tyto has ever stored on the device.
const LEGACY_KEYS = ['tyto_last_send_debug', 'tyto_last_error_v1', 'tyto_first_use'];

export async function readKeyState(key: string): Promise<{ ok: true; value: string | null } | { ok: false }> {
  try {
    return { ok: true, value: await SecureStore.getItemAsync(key) };
  } catch {
    return { ok: false };
  }
}

export async function readKey(key: string): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(key);
  } catch {
    return null;
  }
}

// False when the keychain refused (it can while the phone is locked). Anyone
// about to say "saved" has to check.
export async function writeKey(key: string, value: string): Promise<boolean> {
  try {
    await SecureStore.setItemAsync(key, value);
    return true;
  } catch {
    return false;
  }
}

export async function deleteKey(key: string): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(key);
  } catch {}
}

export async function wipeAll(): Promise<void> {
  await Promise.all([...Object.values(KEYS), ...LEGACY_KEYS].map(deleteKey));
}
