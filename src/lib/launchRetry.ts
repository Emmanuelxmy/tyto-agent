import { AppState } from 'react-native';

const AGAIN_MS = 1500;

// While the phone is locked the keychain can't be read, and Tyto can't show
// anything until it has been. Try again when they open the app, and every so
// often while it is open: it may have come to the front before this started.
export function keepTrying(load: () => void): () => void {
  const whileOpen = () => { if (AppState.currentState === 'active') load(); };
  whileOpen();
  const sub = AppState.addEventListener('change', (state) => { if (state === 'active') load(); });
  const timer = setInterval(whileOpen, AGAIN_MS);
  return () => {
    sub.remove();
    clearInterval(timer);
  };
}
