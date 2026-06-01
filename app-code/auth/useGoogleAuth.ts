import { useState, useEffect, useCallback } from 'react';
import * as AuthSession from 'expo-auth-session';
import {
  buildAuthRequest,
  exchangeCodeForTokens,
  loadTokens,
  clearTokens,
  subscribeToTokensCleared,
  GoogleTokens,
} from './googleAuth';
import { safeEffect, recordError } from '../ui/ErrorBoundary';

export type GoogleAuthStatus = 'unknown' | 'connected' | 'disconnected';

export function useGoogleAuth() {
  const [status, setStatus] = useState<GoogleAuthStatus>('unknown');
  const [tokens, setTokens] = useState<GoogleTokens | null>(null);

  // Check for existing tokens on mount
  useEffect(() => safeEffect('useGoogleAuth.loadTokens', () => {
    loadTokens().then((t) => {
      if (t) {
        setTokens(t);
        setStatus('connected');
      } else {
        setStatus('disconnected');
      }
    }).catch((e) => {
      recordError(new Error(`useGoogleAuth.loadTokens.reject: ${e instanceof Error ? e.message : String(e)}`));
      setStatus('disconnected');
    });
  }), []);

  // Self-heal: when tokens are cleared because a refresh hit a dead grant,
  // reflect 'disconnected' immediately. App.tsx then drops the user at the
  // Google sign-in step for a one-tap reconnect — no stale "connected" state,
  // no need for the user to know the phrase "connect Gmail."
  useEffect(() => safeEffect('useGoogleAuth.tokensClearedWatcher', () => {
    return subscribeToTokensCleared(() => {
      setTokens(null);
      setStatus('disconnected');
    });
  }), []);

  let request: ReturnType<typeof buildAuthRequest>['request'];
  let discovery: ReturnType<typeof buildAuthRequest>['discovery'];
  let redirectUri = '';
  try {
    const built = buildAuthRequest();
    request = built.request;
    discovery = built.discovery;
    redirectUri = built.redirectUri;
  } catch (e) {
    recordError(new Error(`useGoogleAuth.buildAuthRequest: ${e instanceof Error ? e.message : String(e)}`));
    throw e;
  }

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
  useEffect(() => safeEffect('useGoogleAuth.handleResponse', () => {
    if (response?.type !== 'success') return;
    const { code } = response.params;
    const verifier = authRequest?.codeVerifier;
    if (!code || !verifier) return;

    exchangeCodeForTokens(code, verifier, redirectUri)
      .then((t) => {
        setTokens(t);
        setStatus('connected');
      })
      .catch(() => {
        setStatus('disconnected');
      });
  }), [response, authRequest, redirectUri]);

  const connect = useCallback(() => {
    promptAsync();
  }, [promptAsync]);

  const disconnect = useCallback(async () => {
    await clearTokens();
    setTokens(null);
    setStatus('disconnected');
  }, []);

  return { status, tokens, connect, disconnect, response, ready: !!authRequest };
}
