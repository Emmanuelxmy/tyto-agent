// Values baked in at bundle time. EXPO_PUBLIC_* vars come from EAS env
// (`eas env:list --environment production`) or a local .env for dev builds.

export const SERVER_URL = (
  process.env.EXPO_PUBLIC_TYTO_SERVER ||
  process.env.EXPO_PUBLIC_AI_PROXY_URL ||
  'https://tyto-landing.vercel.app'
).replace(/\/+$/, '');

export const GOOGLE_IOS_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ?? '';

// Must match the iOS OAuth client's bundle ID in Google Cloud.
export const OAUTH_SCHEME = 'com.emmanuelxmy.tyto';
