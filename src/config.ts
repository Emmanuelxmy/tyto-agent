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

// Whether the AI may be told roughly what an email is like ("it mentions one
// time"; see hintsFor in brain/details.ts). Off: the case to Google for no paid
// security assessment is that nothing from Gmail leaves the phone, and a hint is
// worked out from Gmail. Turn on only with the owner's yes, once Google's review
// is settled and the privacy policy says so. Blanks are filled in either way.
export const EMAIL_HINTS = process.env.EXPO_PUBLIC_EMAIL_HINTS === 'on';
