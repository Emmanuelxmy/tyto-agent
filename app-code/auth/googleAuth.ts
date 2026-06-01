import * as AuthSession from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import * as SecureStore from 'expo-secure-store';
import Constants from 'expo-constants';

WebBrowser.maybeCompleteAuthSession();

// ─── FILL IN AFTER GOOGLE CONSOLE SETUP ───────────────────────────────────────
// 1. Go to console.cloud.google.com → APIs & Services → Credentials
// 2. Create OAuth 2.0 Client ID → iOS (bundle: com.emmanuelxmy.tyto)
// 3. Also create one for "Web application" (needed for Expo Go testing)
// 4. Paste the iOS client ID below; web client ID goes in .env
const IOS_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ?? '';
const WEB_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ?? '';
// ──────────────────────────────────────────────────────────────────────────────

const ACCESS_TOKEN_KEY = 'tyto_google_access_token';
const REFRESH_TOKEN_KEY = 'tyto_google_refresh_token';
const EXPIRY_KEY = 'tyto_google_token_expiry';

export interface GoogleTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number; // epoch ms
}

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/userinfo.email',
];

export function buildAuthRequest() {
  // Expo Go doesn't have the custom scheme registered so Google rejects it.
  // In Expo Go we use the auth.expo.io proxy + a Desktop-app OAuth client
  // (Desktop clients don't need a client_secret, so token exchange works).
  const isExpoGo = Constants.appOwnership === 'expo';
  const redirectUri = isExpoGo
    ? 'https://auth.expo.io/@emmanuelxmy/tyto'
    : AuthSession.makeRedirectUri({ scheme: 'com.emmanuelxmy.tyto' });
  const clientId = isExpoGo
    ? (process.env.EXPO_PUBLIC_GOOGLE_DESKTOP_CLIENT_ID || WEB_CLIENT_ID)
    : (IOS_CLIENT_ID || WEB_CLIENT_ID);

  const discovery = {
    authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenEndpoint: 'https://oauth2.googleapis.com/token',
    revocationEndpoint: 'https://oauth2.googleapis.com/revoke',
  };

  const request = new AuthSession.AuthRequest({
    clientId,
    scopes: SCOPES,
    redirectUri,
    usePKCE: true,
    extraParams: { access_type: 'offline', prompt: 'consent' },
  });

  return { request, discovery, redirectUri };
}

export async function exchangeCodeForTokens(
  code: string,
  codeVerifier: string,
  redirectUri: string,
): Promise<GoogleTokens> {
  const isExpoGo = Constants.appOwnership === 'expo';
  const clientId = isExpoGo ? WEB_CLIENT_ID : (IOS_CLIENT_ID || WEB_CLIENT_ID);

  const params: Record<string, string> = {
    code,
    client_id: clientId,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
    code_verifier: codeVerifier,
  };
  // Web client requires client_secret for token exchange (unlike iOS/Desktop clients)
  if (isExpoGo && process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_SECRET) {
    params.client_secret = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_SECRET;
  }

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Token exchange failed: ${err}`);
  }

  const data = await res.json();
  const tokens: GoogleTokens = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
  await saveTokens(tokens);
  return tokens;
}

// Distinguishes a dead grant (refresh token revoked/expired — re-auth is
// unavoidable) from a transient failure (network blip, 5xx, rate-limit — a
// retry will succeed). getValidAccessToken only wipes stored tokens on a fatal
// one; nuking them on a transient blip logs the user out for no reason.
export class TokenRefreshError extends Error {
  constructor(public readonly fatal: boolean, message: string) {
    super(message);
    this.name = 'TokenRefreshError';
  }
}

export async function refreshAccessToken(refreshToken: string): Promise<GoogleTokens> {
  const clientId = IOS_CLIENT_ID || WEB_CLIENT_ID;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: clientId,
      grant_type: 'refresh_token',
    }).toString(),
  });

  if (!res.ok) {
    // 400 (invalid_grant) / 401 means the refresh token itself is revoked or
    // expired — that grant is dead, so it's fatal. 5xx / 429 / anything else is
    // transient and must NOT destroy the user's sign-in.
    const body = await res.text().catch(() => '');
    const fatal = res.status === 400 || res.status === 401;
    throw new TokenRefreshError(fatal, `Token refresh failed (${res.status}): ${body}`);
  }

  const data = await res.json();
  const tokens: GoogleTokens = {
    accessToken: data.access_token,
    // Google may rotate the refresh token; if it returns a new one, persist it.
    // Discarding it leaves us refreshing with a stale token that eventually
    // fails and forces a needless re-auth.
    refreshToken: data.refresh_token ?? refreshToken,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
  await saveTokens(tokens);
  return tokens;
}

export async function saveTokens(tokens: GoogleTokens): Promise<void> {
  await Promise.all([
    SecureStore.setItemAsync(ACCESS_TOKEN_KEY, tokens.accessToken),
    SecureStore.setItemAsync(EXPIRY_KEY, String(tokens.expiresAt)),
    tokens.refreshToken
      ? SecureStore.setItemAsync(REFRESH_TOKEN_KEY, tokens.refreshToken)
      : Promise.resolve(),
  ]);
}

export async function loadTokens(): Promise<GoogleTokens | null> {
  const [accessToken, refreshToken, expiryStr] = await Promise.all([
    SecureStore.getItemAsync(ACCESS_TOKEN_KEY),
    SecureStore.getItemAsync(REFRESH_TOKEN_KEY),
    SecureStore.getItemAsync(EXPIRY_KEY),
  ]);
  if (!accessToken || !expiryStr) return null;
  return {
    accessToken,
    refreshToken,
    expiresAt: parseInt(expiryStr, 10),
  };
}

// Fires whenever stored tokens are cleared — most importantly when
// getValidAccessToken hits a dead grant (revoked / no refresh token) and
// re-auth is genuinely required. Lets useGoogleAuth flip gmailStatus to
// 'disconnected' the instant it happens so the app self-heals into a reconnect,
// instead of believing it's still connected until the next cold launch (the
// "it says connect Gmail but I'm already connected" trap). NOT fired on
// transient refresh failures — those keep the tokens, so there's nothing to heal.
type TokensClearedListener = () => void;
const tokensClearedListeners = new Set<TokensClearedListener>();
export function subscribeToTokensCleared(cb: TokensClearedListener): () => void {
  tokensClearedListeners.add(cb);
  return () => { tokensClearedListeners.delete(cb); };
}

export async function clearTokens(): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(ACCESS_TOKEN_KEY),
    SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY),
    SecureStore.deleteItemAsync(EXPIRY_KEY),
  ]);
  tokensClearedListeners.forEach((l) => { try { l(); } catch {} });
}

// Coalesce concurrent refreshes into a single network call. Several Gmail
// calls can fire in parallel (e.g. listEmails + countUnread for "read my
// emails"); without this they'd each POST to the token endpoint at once, and
// with refresh-token rotation the first response can invalidate the token the
// others are still using — turning a benign race into a forced logout.
let inFlightRefresh: Promise<GoogleTokens> | null = null;
function refreshOnce(refreshToken: string): Promise<GoogleTokens> {
  if (!inFlightRefresh) {
    inFlightRefresh = refreshAccessToken(refreshToken).finally(() => {
      inFlightRefresh = null;
    });
  }
  return inFlightRefresh;
}

export async function getValidAccessToken(): Promise<string | null> {
  const tokens = await loadTokens();
  if (!tokens) return null;

  // If token expires within 2 minutes, refresh it
  if (tokens.expiresAt - Date.now() < 2 * 60 * 1000) {
    if (!tokens.refreshToken) {
      // No refresh token — stored tokens are useless. Clear so the auth
      // status flips back to 'disconnected' and the user can re-auth.
      await clearTokens();
      return null;
    }
    try {
      const fresh = await refreshOnce(tokens.refreshToken);
      return fresh.accessToken;
    } catch (e) {
      // Only wipe stored tokens when the grant is definitively dead (revoked /
      // invalid_grant) — the one case where re-auth is truly unavoidable.
      if (e instanceof TokenRefreshError && e.fatal) {
        await clearTokens();
        return null;
      }
      // Transient failure (network / 5xx / rate-limit): keep the user signed
      // in. Fall back to the current access token if it hasn't actually expired
      // yet; otherwise fail this one call softly and let a retry refresh.
      return tokens.expiresAt > Date.now() ? tokens.accessToken : null;
    }
  }

  return tokens.accessToken;
}
