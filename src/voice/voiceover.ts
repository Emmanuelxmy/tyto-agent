import { AccessibilityInfo, AccessibilityRole } from 'react-native';
import { settleWithin } from '../lib/timeout';

// iOS won't let an app turn VoiceOver off, so Tyto takes turns with it.

// For a button that starts Tyto talking or listening: iOS keeps VoiceOver from
// speaking over what follows. React Native supports it but leaves it out of
// its types. (Apple's "direct touch" isn't used because people may have to
// turn it on for each app, and VoiceOver keeps reminding them to.)
export const STARTS_AUDIO = 'startsMedia' as AccessibilityRole;

// About as long as VoiceOver needs to read the name of a screen that just
// opened.
const READING_MS = 1200;

// Call before talking without being tapped. No pause when VoiceOver is off.
export async function letVoiceOverFinish(): Promise<void> {
  let on = false;
  await settleWithin(AccessibilityInfo.isScreenReaderEnabled().then((v) => { on = v; }), 300);
  if (on) await new Promise((r) => setTimeout(r, READING_MS));
}
