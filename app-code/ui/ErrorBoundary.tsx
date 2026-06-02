/**
 * DIAGNOSTIC ErrorBoundary — TEMPORARY.
 * Catches both React render errors (componentDidCatch) and uncaught JS
 * errors routed through `recordError` (called by App.tsx's global handler).
 * Persists the most recent error to SecureStore so a launch-time crash
 * that prevents this boundary from mounting still surfaces on the next
 * cold launch.
 * Remove once we've diagnosed the build-15 crash.
 */
import React from 'react';
import { View, Text, ScrollView, StyleSheet, Pressable } from 'react-native';
import * as SecureStore from 'expo-secure-store';

const LAST_ERROR_KEY = 'tyto_last_error_v1';

type Listener = (err: Error) => void;
const listeners = new Set<Listener>();
let pendingError: Error | null = null;

/**
 * Wrap a useEffect callback so any throw becomes a labeled, on-screen error
 * instead of the generic "undefined is not a function" we'd otherwise see.
 * Usage: `useEffect(() => safeEffect('useGoogleAuth.loadTokens', () => { ... }), [])`
 */
export function safeEffect(label: string, fn: () => void | (() => void)): void | (() => void) {
  try {
    return fn();
  } catch (e) {
    recordError(new Error(`${label}: ${e instanceof Error ? e.message : String(e)}`));
  }
}

export function recordError(err: unknown) {
  const e = err instanceof Error ? err : new Error(String(err));
  pendingError = e;
  try {
    SecureStore.setItemAsync(
      LAST_ERROR_KEY,
      JSON.stringify({
        message: e.message ?? String(e),
        stack: e.stack ?? '',
        time: Date.now(),
      }),
    );
  } catch {}
  listeners.forEach(l => {
    try { l(e); } catch {}
  });
}

function subscribe(cb: Listener): () => void {
  listeners.add(cb);
  if (pendingError) cb(pendingError);
  return () => { listeners.delete(cb); };
}

async function loadPersistedError(): Promise<{ message: string; stack: string; time: number } | null> {
  try {
    const raw = await SecureStore.getItemAsync(LAST_ERROR_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function clearPersistedError(): Promise<void> {
  try { await SecureStore.deleteItemAsync(LAST_ERROR_KEY); } catch {}
}

interface State {
  liveError: Error | null;
  persisted: { message: string; stack: string; time: number } | null;
}

interface Props {
  children: React.ReactNode;
}

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { liveError: null, persisted: null };
  private unsub?: () => void;

  componentDidMount() {
    this.unsub = subscribe(err => this.setState({ liveError: err }));
    loadPersistedError().then(p => {
      if (p && !this.state.liveError) this.setState({ persisted: p });
    });
  }

  componentWillUnmount() {
    this.unsub?.();
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { liveError: error };
  }

  componentDidCatch(error: Error) {
    recordError(error);
  }

  private handleClear = () => {
    clearPersistedError();
    this.setState({ liveError: null, persisted: null });
  };

  render() {
    const live = this.state.liveError;
    const persisted = this.state.persisted;
    if (!live && !persisted) return this.props.children;

    const message = live?.message ?? persisted?.message ?? 'Unknown error';
    const stack = live?.stack ?? persisted?.stack ?? '(no stack)';
    const source = live ? 'CURRENT LAUNCH' : 'PREVIOUS LAUNCH (persisted)';
    const when = persisted ? new Date(persisted.time).toISOString() : '';

    return (
      <View style={styles.root}>
        <ScrollView contentContainerStyle={styles.scroll}>
          <Text style={styles.title}>TYTO CRASHED</Text>
          <Text style={styles.source}>{source}{when ? `  ·  ${when}` : ''}</Text>

          <Text style={styles.label}>Message</Text>
          <Text selectable style={styles.message}>{message}</Text>

          <Text style={styles.label}>Stack</Text>
          <Text selectable style={styles.stack}>{stack}</Text>

          <Pressable style={styles.button} onPress={this.handleClear}>
            <Text style={styles.buttonText}>Clear & retry</Text>
          </Pressable>
        </ScrollView>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  root:    { flex: 1, backgroundColor: '#0a0a0f' },
  scroll:  { padding: 24, paddingTop: 80, paddingBottom: 60 },
  title:   { color: '#ff5577', fontSize: 22, fontWeight: 'bold', marginBottom: 8 },
  source:  { color: '#888', fontSize: 11, marginBottom: 24 },
  label:   { color: '#666', fontSize: 11, marginTop: 16, marginBottom: 6, textTransform: 'uppercase', letterSpacing: 1 },
  message: { color: '#fff', fontSize: 15, lineHeight: 22 },
  stack:   { color: '#aaa', fontSize: 10, fontFamily: 'Courier', lineHeight: 14 },
  button:  { marginTop: 32, padding: 14, backgroundColor: '#222', borderRadius: 8, alignItems: 'center' },
  buttonText: { color: '#fff', fontSize: 14 },
});
