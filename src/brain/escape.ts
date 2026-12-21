// Ways out of a draft. While an email is being written almost anything could
// be part of it, so these only count as the whole of what was said: "go back"
// on its own leaves, "go back to the office on Friday" is dictation.
import { normalize } from './commands';

const LEAD = /^(?:(?:hey |ok |okay )?tyto|please|ok|okay|um|uh|so|just|can you|could you|would you|will you|can we|could we|i want to|i wanna|i want you to|i'd like to|i'd like you to|i need to|i need you to|let me|let's|lets|actually|no|wait|oh)\s+/;
const TAIL = /\s+(?:please|now|for now|for the moment|right now|thanks|thank you|tyto)$/;

export function core(text: string): string {
  let s = normalize(text);
  for (let i = 0; i < 6; i++) {
    const next = s.replace(LEAD, '').replace(TAIL, '');
    if (next === s || !next) break;
    s = next;
  }
  return s;
}

const THING = "(?:this|that|the|my|this whole|the whole)? ?(?:e-?mail|draft|message|reply|note|one|thing)";
const LEAVE = new RegExp([
  `^get (?:me )?out(?: of (?:here|this|it|${THING}))?$`,
  `^(?:i )?(?:want|need) (?:to )?(?:get )?out(?: of (?:here|this|it|${THING}))?$`,
  '^(?:go|take me|bring me) back(?: to (?:the |my )?(?:inbox|e-?mails?|mail|main (?:menu|screen)|start|home|beginning))?$',
  '^(?:go|take me|bring me) (?:to )?(?:the |my )?(?:inbox|main (?:menu|screen)|home(?: screen)?)$',
  '^(?:back to )?(?:the |my )?(?:inbox|main menu|home screen)$',
  `^(?:i'?m |i am )?(?:done|finished|through) with (?:this|that|it|${THING})$`,
  `^(?:leave|exit|close|quit|abandon|get out of|step out of|step away from|park|pause|put away|put aside|set aside|save) ${THING}$`,
  `^forget about (?:this|that|it|${THING})$|^(?:forget|never ?mind) (?:this|${THING})$`,
  "^i (?:don't|do not) want to (?:do|write|finish) (?:this|that|it)(?: (?:now|right now|anymore))?$",
  '^(?:i give up|cancel and go back|enough|stop this|stop it|stop writing|stop the draft|stop the e-?mail)$',
].join('|'));

// "Stop, stop", "wait wait", "stop, wait".
const STOP_STOP = /^(?:stop|wait|hold on|hang on)(?: (?:stop|wait|hold on|hang on|please|tyto|it|now))+$/;

export function isLeaveDraft(text: string): boolean {
  return LEAVE.test(core(text));
}

// Plain "go back", which in a draft with earlier wording means that wording.
export function isBareBack(text: string): boolean {
  return /^(?:go|take me|bring me|take it) back$/.test(core(text));
}

export function isRepeatedStop(text: string): boolean {
  return STOP_STOP.test(normalize(text));
}

// The answer to "Should I erase everything?" Nothing ambiguous counts, and
// never the AI's reading of it.
export function isPlainYes(text: string): boolean {
  return /^(?:yes|yeah|yep|yup|yes please|yes go ahead|yes do it|go ahead|do it|confirm|confirmed|yes (?:delete|erase|wipe)(?: it| everything| it all| my data)?|(?:delete|erase|wipe) (?:it|everything|it all))$/.test(normalize(text).replace(/^(?:ok|okay) /, ''));
}
