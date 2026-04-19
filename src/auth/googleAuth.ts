import * as AuthSession from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import * as SecureStore from 'expo-secure-store';

WebBrowser.maybeCompleteAuthSession();

// ─── FILL IN AFTER GOOGLE CONSOLE SETUP ───────────────────────────────────────
// 1. Go to console.cloud.google.com → APIs & Services → Credentials
// 2. Create OAuth 2.0 Client ID → iOS (bundle: com.emmanuelxmy.irisagent)
// 3. Also create one for "Web application" (needed for Expo Go testing)
// 4. Paste the iOS client ID below; web client ID goes in .env
const IOS_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ?? '';
const WEB_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ?? '';
// ──────────────────────────────────────────────────────────────────────────────

const ACCESS_TOKEN_KEY = 'iris_google_access_token';
const REFRESH_TOKEN_KEY = 'iris_google_refresh_token';
const EXPIRY_KEY = 'iris_google_token_expiry';

export interface GoogleTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number; // epoch ms
}

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/userinfo.email',
];

export function buildAuthRequest() {
  const redirectUri = AuthSession.makeRedirectUri({ scheme: 'com.emmanuelxmy.irisagent' });

  const discovery = {
    authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenEndpoint: 'https://oauth2.googleapis.com/token',
    revocationEndpoint: 'https://oauth2.googleapis.com/revoke',
  };

  const request = new AuthSession.AuthRequest({
    clientId: IOS_CLIENT_ID || WEB_CLIENT_ID,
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
  const clientId = IOS_CLIENT_ID || WEB_CLIENT_ID;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: codeVerifier,
    }).toString(),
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

  if (!res.ok) throw new Error('Token refresh failed');

  const data = await res.json();
  const tokens: GoogleTokens = {
    accessToken: data.access_token,
    refreshToken,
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

export async function clearTokens(): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(ACCESS_TOKEN_KEY),
    SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY),
    SecureStore.deleteItemAsync(EXPIRY_KEY),
  ]);
}

export async function getValidAccessToken(): Promise<string | null> {
  const tokens = await loadTokens();
  if (!tokens) return null;

  // If token expires within 2 minutes, refresh it
  if (tokens.expiresAt - Date.now() < 2 * 60 * 1000) {
    if (!tokens.refreshToken) return null;
    try {
      const fresh = await refreshAccessToken(tokens.refreshToken);
      return fresh.accessToken;
    } catch {
      return null;
    }
  }

  return tokens.accessToken;
}
