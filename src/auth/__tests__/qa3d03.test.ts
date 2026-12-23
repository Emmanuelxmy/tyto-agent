// Pressing Cancel on Google's permission page comes back as an error redirect.
jest.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: () => {} }));
jest.mock('expo-auth-session', () => ({
  makeRedirectUri: () => 'app:/',
  AuthRequest: class { codeVerifier = 'v'; promptAsync = async () => ({ type: 'error', params: { error: 'access_denied' } }); },
}));
jest.mock('../../config', () => ({ GOOGLE_IOS_CLIENT_ID: 'client', OAUTH_SCHEME: 'app' }));

import { signIn } from '../google';

it('treats a refusal on Google\'s page as closed by the person, not as a failure', async () => {
  expect(await signIn()).toBe('cancelled');
});
