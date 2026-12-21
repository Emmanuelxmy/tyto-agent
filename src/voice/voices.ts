// Which iOS voices Tyto offers, in what order, and how each is described,
// in plain TypeScript so it can be tested without a phone. Only voices
// already installed on the iPhone are listed; nothing is downloaded.

export interface InstalledVoice { identifier: string; name: string; language: string; quality?: string }

export type VoiceQuality = 'premium' | 'enhanced' | 'standard';

export interface VoiceOption {
  id: string;
  name: string;
  quality: VoiceQuality;
  language: string;
  accent: string;
}

const ACCENTS: Record<string, string> = {
  US: 'American', GB: 'British', AU: 'Australian', IE: 'Irish', IN: 'Indian', ZA: 'South African',
  CA: 'Canadian', NZ: 'New Zealand', SG: 'Singaporean',
};

export function qualityOf(v: InstalledVoice): VoiceQuality {
  if (/premium/i.test(v.identifier) || v.quality === 'Premium') return 'premium';
  if (/enhanced/i.test(v.identifier) || v.quality === 'Enhanced') return 'enhanced';
  return 'standard';
}

export function accentOf(language: string): string {
  const tag = language.replace('_', '-');
  if (/gbsct|scotland/i.test(tag)) return 'Scottish';
  return ACCENTS[tag.split('-')[1]?.toUpperCase() ?? ''] ?? 'English';
}

// Apple's novelty voices (Bells, Bubbles, Zarvox…) live under this prefix.
const NOVELTY = /speech\.synthesis\.voice/i;

// Best first: premium, then enhanced, then the rest; the device's own English
// before other accents; then by name. One entry per name and accent.
export function voiceOptions(all: InstalledVoice[], locale: string): VoiceOption[] {
  const rank: Record<VoiceQuality, number> = { premium: 0, enhanced: 1, standard: 2 };
  const seen = new Set<string>();
  return all
    .filter((v) => /^en[-_]/i.test(v.language ?? '') && !NOVELTY.test(v.identifier) && !!v.name)
    .map((v): VoiceOption => ({ id: v.identifier, name: v.name.replace(/\s*\((?:premium|enhanced)\)\s*$/i, ''), quality: qualityOf(v), language: v.language.replace('_', '-'), accent: accentOf(v.language) }))
    .sort((a, b) => rank[a.quality] - rank[b.quality]
      || (a.language === locale ? 0 : 1) - (b.language === locale ? 0 : 1)
      || a.name.localeCompare(b.name))
    .filter((v) => {
      const key = `${v.name}|${v.language}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

// "Ava, premium, American": what VoiceOver and Tyto say about a voice.
export function describeVoice(v: VoiceOption): string {
  return [v.name, v.quality === 'standard' ? '' : v.quality, v.accent].filter(Boolean).join(', ');
}

// A voice they named ("Alex", "the Daniel voice"), if it is installed.
export function findVoice(options: VoiceOption[], spoken: string): VoiceOption | null {
  const want = spoken.toLowerCase().replace(/^the /, '').replace(/(?:'s)? voice$/, '').trim();
  if (!want) return null;
  return options.find((v) => v.name.toLowerCase() === want)
    ?? options.find((v) => v.name.toLowerCase().split(/\s+/)[0] === want)
    ?? null;
}

// Where to get more voices. Said, never assumed: not every iPhone offers
// every voice (Alex among them), so this only says where Apple lists them.
export const WHERE_VOICES_ARE = 'Apple lists the voices your iPhone can download in Settings, Accessibility, Spoken Content, Voices, English.';

// English voice names Apple has shipped, so "use Alex" can be told where to
// find a voice that isn't installed, while "use Gmail" is not taken for one.
export const APPLE_VOICE_NAMES = new Set(('alex ava allison samantha susan tom victoria fred daniel kate serena oliver arthur martha ' +
  'karen lee moira rishi tessa fiona veena nicky aaron evan joelle nathan noelle zoe gordon catherine malcolm stephanie jamie siri').split(' '));
