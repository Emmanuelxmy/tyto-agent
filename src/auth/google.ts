import * as AuthSession from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import { GOOGLE_IOS_CLIENT_ID, OAUTH_SCHEME } from '../config';
import { errorTag } from '../lib/errorTag';
import { createStore, useStore } from '../lib/store';
import { fetchWithTimeout } from '../lib/timeout';
import { KEYS, deleteKey, readKey, readKeyState, writeKey } from '../lib/secure';

WebBrowser.maybeCompleteAuthSession();

// gmail.modify covers reading, marking read, archiving/restoring, moving to
// Trash/restoring (never permanent deletion), and sending messages/replies.
// openid yields an ID token: proof of who the user is for Tyto's server that,
// unlike the access token, can't open their mailbox — so Gmail data and Gmail
// access never leave the phone.
const SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/gmail.modify',
];
const MODIFY_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';

const DISCOVERY: AuthSession.DiscoveryDocument = {
  authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenEndpoint: 'https://oauth2.googleapis.com/token',
  revocationEndpoint: 'https://oauth2.googleapis.com/revoke',
};

export type AuthStatus = 'loading' | 'signed_out' | 'signed_in';

interface AuthState {
  status: AuthStatus;
  // False for testers who signed in on an older build that only asked for
  // read access — Tyto still reads and sends, but can't mark read or archive.
  canModify: boolean;
}

export const authStore = createStore<AuthState>({ status: 'loading', canModify: false });
export const useAuth = () => useStore(authStore);

interface Tokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
  scopes: string[];
  idToken: string | null;
}

async function loadTokens(): Promise<Tokens | 'locked' | null> {
  const [accessToken, refreshToken, expiry, scopes, idToken] = await Promise.all([
    readKeyState(KEYS.accessToken),
    readKeyState(KEYS.refreshToken),
    readKeyState(KEYS.tokenExpiry),
    readKeyState(KEYS.grantedScopes),
    readKeyState(KEYS.idToken),
  ]);
  if (!accessToken.ok || !refreshToken.ok || !expiry.ok || !scopes.ok || !idToken.ok) return 'locked';
  if (!accessToken.value || !expiry.value) return null;
  return {
    accessToken: accessToken.value,
    refreshToken: refreshToken.value,
    expiresAt: parseInt(expiry.value, 10) || 0,
    scopes: scopes.value ? scopes.value.split(' ') : [],
    idToken: idToken.value,
  };
}

async function saveTokens(t: Tokens): Promise<void> {
  await Promise.all([
    writeKey(KEYS.accessToken, t.accessToken),
    writeKey(KEYS.tokenExpiry, String(t.expiresAt)),
    t.refreshToken ? writeKey(KEYS.refreshToken, t.refreshToken) : Promise.resolve(),
    t.scopes.length ? writeKey(KEYS.grantedScopes, t.scopes.join(' ')) : Promise.resolve(),
    t.idToken ? writeKey(KEYS.idToken, t.idToken) : Promise.resolve(),
  ]);
}

// Which sign-in the tokens belong to. A renewal started for an earlier one is
// thrown away: it must not bring back a signed-out account or overwrite the
// next one.
let session = 0;

async function clearTokens(): Promise<void> {
  session += 1;
  inFlight = null;
  await Promise.all([KEYS.accessToken, KEYS.refreshToken, KEYS.tokenExpiry, KEYS.grantedScopes, KEYS.idToken].map(deleteKey));
}

function setSignedIn(scopes: string[]) {
  // Old grants stored no scope list; assume read-only until proven otherwise.
  authStore.set({ status: 'signed_in', canModify: scopes.includes(MODIFY_SCOPE) });
}

export async function initAuth(): Promise<void> {
  const tokens = await loadTokens();
  if (tokens === 'locked') return;
  // Grants from older builds have no ID token (and only read access). Ask
  // those users to sign in once more rather than run half-working.
  if (tokens && tokens.idToken) setSignedIn(tokens.scopes);
  else {
    if (tokens) await clearTokens();
    authStore.set({ status: 'signed_out', canModify: false });
  }
}

// 'no_permission': they signed in but left Google's Gmail checkbox unticked.
export type SignInResult = 'ok' | 'cancelled' | 'failed' | 'no_permission';

export async function signIn(): Promise<SignInResult> {
  if (!GOOGLE_IOS_CLIENT_ID) {
    console.warn('[auth] EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID is not set');
    return 'failed';
  }
  try {
    const redirectUri = AuthSession.makeRedirectUri({ scheme: OAUTH_SCHEME });
    const request = new AuthSession.AuthRequest({
      clientId: GOOGLE_IOS_CLIENT_ID,
      scopes: SCOPES,
      redirectUri,
      usePKCE: true,
      // offline + consent is what makes Google return a refresh token every time.
      extraParams: { access_type: 'offline', prompt: 'consent' },
    });
    const result = await request.promptAsync(DISCOVERY);
    if (result.type === 'cancel' || result.type === 'dismiss' || result.type === 'locked') return 'cancelled';
    // "Cancel" on Google's own page arrives as an error redirect.
    if (result.type === 'error' && result.params?.error === 'access_denied') return 'cancelled';
    if (result.type !== 'success' || !result.params.code || !request.codeVerifier) return 'failed';

    const res = await fetchWithTimeout(DISCOVERY.tokenEndpoint!, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: result.params.code,
        client_id: GOOGLE_IOS_CLIENT_ID,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
        code_verifier: request.codeVerifier,
      }).toString(),
    });
    if (!res.ok) {
      console.warn('[auth] token exchange failed', res.status);
      return 'failed';
    }
    const data = await res.json();
    const scopes = typeof data.scope === 'string' ? data.scope.split(' ') : SCOPES;
    // Without this nothing in Tyto works, so it isn't a finished sign-in.
    if (!scopes.includes(MODIFY_SCOPE)) return 'no_permission';
    const tokens: Tokens = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? null,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
      scopes,
      idToken: data.id_token ?? null,
    };
    session += 1;
    inFlight = null;
    await saveTokens(tokens);
    setSignedIn(scopes);
    return 'ok';
  } catch (e) {
    console.warn('[auth] sign-in error', errorTag(e));
    return 'failed';
  }
}

// Couldn't renew the access token. `status` is 0 when Google wasn't reached.
export class RefreshError extends Error {
  constructor(readonly fatal: boolean, readonly status: number, message: string) {
    super(message);
  }
}

async function refresh(tokens: Tokens): Promise<Tokens> {
  const mine = session;
  const res = await fetchWithTimeout(DISCOVERY.tokenEndpoint!, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: tokens.refreshToken!,
      client_id: GOOGLE_IOS_CLIENT_ID,
      grant_type: 'refresh_token',
    }).toString(),
  });
  if (!res.ok) {
    // 400 invalid_grant / 401: the grant was revoked or expired — re-auth is
    // the only way out. Anything else (5xx, 429, offline) is transient and must
    // not sign the user out.
    throw new RefreshError(res.status === 400 || res.status === 401, res.status, `refresh ${res.status}`);
  }
  const data = await res.json();
  const next: Tokens = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? tokens.refreshToken,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    scopes: typeof data.scope === 'string' ? data.scope.split(' ') : tokens.scopes,
    idToken: data.id_token ?? tokens.idToken,
  };
  if (mine !== session) throw new RefreshError(false, 0, 'signed out meanwhile');
  await saveTokens(next);
  return next;
}

// Several Gmail calls can need a fresh token at once; coalesce them into one
// refresh so a rotated refresh token can't invalidate a sibling request.
let inFlight: Promise<Tokens> | null = null;

// Null means the user has to sign in again. A failure that may pass (offline,
// Google down) throws instead, so it's never mistaken for a lost sign-in.
export async function getAccessToken(opts: { forceRefresh?: boolean } = {}): Promise<string | null> {
  const tokens = await loadTokens();
  if (tokens === 'locked') return null;
  if (!tokens) {
    if (authStore.get().status === 'signed_in') authStore.set({ status: 'signed_out', canModify: false });
    return null;
  }
  const expiringSoon = tokens.expiresAt - Date.now() < 2 * 60 * 1000;
  if (!expiringSoon && !opts.forceRefresh) return tokens.accessToken;
  if (!tokens.refreshToken) {
    await expireSession();
    return null;
  }
  const mine = session;
  try {
    if (!inFlight) {
      const started: Promise<Tokens> = refresh(tokens).finally(() => { if (inFlight === started) inFlight = null; });
      inFlight = started;
    }
    return (await inFlight).accessToken;
  } catch (e) {
    // Signed out, or someone else signed in, while Google was answering.
    if (mine !== session) return null;
    if (e instanceof RefreshError && e.fatal) {
      await expireSession();
      return null;
    }
    if (!opts.forceRefresh && tokens.expiresAt > Date.now()) return tokens.accessToken;
    throw e instanceof RefreshError ? e : new RefreshError(false, 0, e instanceof Error ? e.message : '');
  }
}

function jwtPayload(jwt: string): Record<string, unknown> | null {
  try {
    const payload = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(payload + '='.repeat((4 - (payload.length % 4)) % 4)));
    return json && typeof json === 'object' ? (json as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function jwtExpiry(jwt: string): number {
  const json = jwtPayload(jwt);
  return typeof json?.exp === 'number' ? json.exp * 1000 : 0;
}

// Opaque account identifier from the Google ID token (`sub`) for scoping local
// safety records without storing email addresses or message content.
export async function getAccountId(): Promise<string | null> {
  const idToken = await readKey(KEYS.idToken);
  if (!idToken) return null;
  const sub = jwtPayload(idToken)?.sub;
  return typeof sub === 'string' && sub.trim() ? sub.trim() : null;
}

// Identity for Tyto's own server. Google returns a fresh ID token alongside
// each access-token refresh, so an expired one is renewed the same way.
export async function getIdentityToken(): Promise<string | null> {
  const tokens = await loadTokens();
  if (!tokens || tokens === 'locked' || !tokens.idToken) return null;
  if (jwtExpiry(tokens.idToken) - Date.now() > 2 * 60 * 1000) return tokens.idToken;
  try {
    await getAccessToken({ forceRefresh: true });
  } catch {
    return null;
  }
  const refreshed = await loadTokens();
  return refreshed && refreshed !== 'locked' && refreshed.idToken && jwtExpiry(refreshed.idToken) > Date.now() ? refreshed.idToken : null;
}

// Gmail turned the access token away. Treat it as expired so the next request
// renews it. False when there is nothing to renew it with.
export async function renewAccessTokenNextTime(): Promise<boolean> {
  if (!(await readKey(KEYS.refreshToken))) return false;
  await writeKey(KEYS.tokenExpiry, '0');
  return true;
}

// The grant is dead; drop it and let the app route back to sign-in.
export async function expireSession(): Promise<void> {
  await clearTokens();
  authStore.set({ status: 'signed_out', canModify: false });
}

// Revoke at Google too, so "sign out" really disconnects Tyto from the account.
export async function signOut(): Promise<void> {
  const tokens = await loadTokens();
  const token = tokens && tokens !== 'locked' ? (tokens.refreshToken ?? tokens.accessToken) : undefined;
  if (token) {
    fetch(DISCOVERY.revocationEndpoint!, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
    }).catch(() => {});
  }
  await deleteKey(KEYS.pendingSend);
  await deleteKey(KEYS.draft);
  await expireSession();
}
