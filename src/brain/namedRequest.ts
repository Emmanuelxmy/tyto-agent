import { refersBack } from './references';

// Plain requests about somebody by name: "read owen", "read me gareth's",
// "what's alfie said", "bin the gym one", "answer ewan tell him forty bales".
//
// This only says what the sentence would mean if the words in the name's place
// are a name. Whoever calls it must find them in the mailbox first, and nothing
// here is acted on otherwise. The phone can check that and the AI can't: it is
// never told who has written. So these needn't wait for it, or tell it a name.
//
// Every word has to fit one of these shapes. A change of mind, a second request
// or a word that isn't expected, and it's left to the AI.

export type NamedRequest =
  | { act: 'read' | 'tell'; name: string }
  | { act: 'archive' | 'trash'; name: string }
  | { act: 'reply'; name: string; body: string };

const NAME = "([a-z][a-z'.-]*(?: [a-z][a-z'.-]*){0,2}?)";
const ONE = '(?:one|e-?mail|message|mail|thing)';
const ASIDE = '(?: (?:to me|out|out loud|please|now|then|again|yet|today))*';

// Words that point, ask, count or do something. With one of them in the name's
// place the sentence is a different one from what it looks like.
const NOT_NAMES = new Set(`a an the i i'm i've i'll me my mine you your he she they him her them his hers their theirs it its it's that that's this these those us we our who what when where which why how
  is are was were be been do does did done has have had can could will would should may might must not no yes don't
  and or but so if then than as of to in on at by for from with about into out up off over again back
  one ones same before earlier thing things stuff all any anything some something every everything everyone everybody someone somebody nobody none both either neither other others another else rest
  first second third fourth fifth next last previous latest newest oldest new old recent unread same whole full actual real big bigger biggest small smaller long longer short shorter urgent important
  two three four five six seven eight nine ten
  email emails e-mail mail message messages inbox draft drafts reply attachment attachments file subject text words bit part sentence line name names number time date address
  read open play hear tell say said ask send write archive delete bin trash bring put make get find check stop wait just really actually please now today tomorrow yesterday tonight
  monday tuesday wednesday thursday friday saturday sunday more less voice settings tyto person people guy man woman lady lad lass`.split(/\s+/));

const nameOf = (raw: string | undefined): string | null => {
  const name = (raw ?? '').replace(/^(?:the|my|our|ma) /, '').replace(/'s$/, '');
  return name && name.split(' ').every((w) => !NOT_NAMES.has(w)) ? name : null;
};

const READ = new RegExp(`^(?:read|open|play|hear)(?: (?:me|us))? ${NAME}(?:'s)?(?: ${ONE})?${ASIDE}$`);
const TELL = [
  // "What's Alfie said", "what Keisha sayin", "what did Tracey send"
  new RegExp(`^what(?:'s| is| has| did| does)? ${NAME} (?:been )?(?:say|said|says|saying|sayin|send|sent|sends|sending|ask|asks|asked|asking|want|wants|wanted|wanting|need|needs|write|wrote|written|after|(?:on|going on|talking|talkin|moaning|chatting|asking|writing) (?:about|bout))${ASIDE}$`),
  new RegExp(`^(?:what'?s|what is|anything|owt|any word|any news|something) (?:new |come |came |important |urgent |interesting |good )?(?:in )?from ${NAME}${ASIDE}$`),
  new RegExp(`^(?:has|did) ${NAME} (?:sent?|e-?mail(?:ed)?|messaged?|write|written|been in touch|get in touch|got in touch)(?: (?:me|us))?(?: (?:anything|something|owt))?${ASIDE}$`),
  new RegExp(`^(?:tell me |and )what ${NAME} (?:says|said|wants|wanted|sent|wrote|is saying|is asking|asked)${ASIDE}$`),
];
const FILE = new RegExp(`^(archive|bin|delete|trash|get rid of) the ${NAME} (?:one|e-?mail|message)$`);
const REPLY = [
  new RegExp(`^(?:reply|respond|write back|get back) to ${NAME} (?:and )?(?:say|saying|tell (?:him|her|them)|telling (?:him|her|them)|to say)(?: that)? (.+)$`),
  new RegExp(`^answer ${NAME} (?:and )?(?:say|saying|tell (?:him|her|them)|telling (?:him|her|them)|to say)(?: that)? (.+)$`),
];
// Something else to do, or when to do it: more than words for an email.
const MORE_TO_DO = /\b(?:send|sent|archive|delete|bin|trash|draft|reply|read (?:me|it|the)|(?:and|then) (?:tell|ask|email|write|open|read|find|check|say)|scratch|instead|actually|no wait|i mean|sorry no|the (?:time|date|day|place|address|number|amount|price) (?:he|she|they))\b/;

const HELLO = /^(?:(?:yo|oi|ay|aye|hiya|morning|orright|cool|fine|lovely|great) )+/;

export function namedRequest(asked: string): NamedRequest | null {
  const plain = asked.replace(HELLO, '');
  for (const shape of REPLY) {
    const m = plain.match(shape);
    const name = nameOf(m?.[1]);
    if (m && name) return MORE_TO_DO.test(m[2]) || refersBack(m[2]) || m[2].split(' ').length < 2 ? null : { act: 'reply', name, body: m[2] };
  }
  const file = plain.match(FILE);
  if (file) {
    const name = nameOf(file[2]);
    return name ? { act: file[1] === 'archive' ? 'archive' : 'trash', name } : null;
  }
  const read = nameOf(plain.match(READ)?.[1]);
  if (read) return { act: 'read', name: read };
  for (const shape of TELL) {
    const name = nameOf(plain.match(shape)?.[1]);
    if (name) return { act: 'tell', name };
  }
  return null;
}
