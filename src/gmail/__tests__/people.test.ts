import type { Contact } from '../contacts';
import { narrow, organisation, splitPerson } from '../people';

const at = (name: string, email: string): Contact => ({ name, email, score: 3 });
const home = at('Emmanuel Roy', 'emmanuel.roy@gmail.com');
const work = at('Emmanuel Tremblay', 'etremblay@mail.mcgill.ca');
const bank = at('Emmanuel Côté', 'ecote@desjardins.com');
const all = [home, work, bank];

describe('telling people with the same name apart', () => {
  it.each([
    ['the mcgill one', work],
    ['emmanuel from mcgill', work],
    ['the one at mc gill', work],
    ['tremblay', work],
    ['emmanuel trembley', work],
    ['cote', bank],
    ['his gmail', home],
    ['the personal one', home],
    ['the one whose last name is roy', home],
    ['the first one', home],
    ['number 2', work],
    ['two', work],
    ['the last one', bank],
  ])('"%s"', (said, who) => {
    expect(narrow(all, said, 'emmanuel')).toEqual([who]);
  });

  it('keeps everyone who fits when that is more than one', () => {
    expect(narrow(all, 'his work email', 'emmanuel')).toEqual([work, bank]);
  });

  it('matches nobody rather than guessing', () => {
    for (const said of ['emmanuel', 'the one from toronto', 'what', 'um the one', 'no thanks']) expect(narrow(all, said, 'emmanuel')).toEqual([]);
  });

  it('names the organisation, not the mail server', () => {
    expect(organisation('a@mail.mcgill.ca')).toBe('mcgill');
    expect(organisation('a@gmail.com')).toBe('gmail');
    expect(organisation('a@news.bbc.co.uk')).toBe('bbc');
    expect(organisation('a@me.com')).toBe('me');
  });

  it('separates the name from the description', () => {
    expect(splitPerson('emmanuel from mcgill')).toEqual({ name: 'emmanuel', hint: 'mcgill' });
    expect(splitPerson('emmanuel at work')).toEqual({ name: 'emmanuel', hint: 'work' });
    expect(splitPerson('emmanuel tremblay')).toEqual({ name: 'emmanuel tremblay', hint: '' });
  });
});
