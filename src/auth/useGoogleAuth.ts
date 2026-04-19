import { useState, useEffect, useCallback } from 'react';
import * as AuthSession from 'expo-auth-session';
import {
  buildAuthRequest,
  exchangeCodeForTokens,
  loadTokens,
  clearTokens,
  GoogleTokens,
} from './googleAuth';

export type GoogleAuthStatus = 'unknown' | 'connected' | 'disconnected';

export function useGoogleAuth() {
  const [status, setStatus] = useState<GoogleAuthStatus>('unknown');
  const [tokens, setTokens] = useState<GoogleTokens | null>(null);

  // Check for existing tokens on mount
  useEffect(() => {
    loadTokens().then((t) => {
      if (t) {
        setTokens(t);
        setStatus('connected');
      } else {
        setStatus('disconnected');
      }
    });
  }, []);

  const { request, discovery, redirectUri } = buildAuthRequest();

  const [authRequest, response, promptAsync] = AuthSession.useAuthRequest(
    {
      clientId: request.clientId,
      scopes: request.scopes,
      redirectUri,
      usePKCE: true,
      extraParams: { access_type: 'offline', prompt: 'consent' },
    },
    discovery,
  );

  // Handle OAuth response
  useEffect(() => {
    if (response?.type !== 'success') return;
    const { code } = response.params;
    const verifier = authRequest?.codeVerifier;
    if (!code || !verifier) return;

    exchangeCodeForTokens(code, verifier, redirectUri)
      .then((t) => {
        setTokens(t);
        setStatus('connected');
      })
      .catch(() => setStatus('disconnected'));
  }, [response, authRequest, redirectUri]);

  const connect = useCallback(() => {
    promptAsync();
  }, [promptAsync]);

  const disconnect = useCallback(async () => {
    await clearTokens();
    setTokens(null);
    setStatus('disconnected');
  }, []);

  return { status, tokens, connect, disconnect, ready: !!authRequest };
}
