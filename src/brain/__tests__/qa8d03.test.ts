import { swapIn } from '../speech';

// "Change Friday to Monday please" wrote "please" into the email.
describe('a polite word on the end of an edit', () => {
  it.each(['please', 'for me', 'thanks', 'thank you', 'please thanks'])('is not written into the email: "%s"', (word) => {
    expect(swapIn(`change friday to monday ${word}`)).toEqual({ from: 'friday', to: 'monday' });
  });

  it('is dropped from the old word too', () => {
    expect(swapIn('say monday instead of friday please')).toEqual({ from: 'friday', to: 'monday' });
  });

  // It may be part of what they want written, so it is left to someone who can tell.
  it.each(['change cheers to many thanks', 'change bye to yes please', 'change bob to rob please'])('is not guessed at: "%s"', (said) => {
    expect(swapIn(said)).toBeNull();
  });

  it('leaves a new word that is itself polite', () => {
    expect(swapIn('change cheers to thanks')).toEqual({ from: 'cheers', to: 'thanks' });
  });
});
