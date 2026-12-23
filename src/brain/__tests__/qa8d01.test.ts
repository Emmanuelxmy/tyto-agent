import { matchCommand } from '../commands';

// "Did anyone write to me?" searched for mail from a person called "anyone".
describe('"anyone" is not a name', () => {
  it.each(['did anyone write to me', 'has anybody emailed me', 'did anyone email me today', 'has someone messaged me', 'did anybody get in touch'])('checks the inbox: "%s"', (said) => {
    expect(matchCommand(said)).toEqual({ kind: 'check_inbox' });
  });

  it('never becomes a sender', () => {
    for (const said of ['did anyone write about the flat', 'what did anybody say', 'anything from anyone about the car']) {
      const c = matchCommand(said) as any;
      expect(`${c?.sender ?? ''}`).not.toMatch(/any|some|no/);
    }
  });

  it('still takes a real name', () => {
    expect(matchCommand('did Anya write to me')).toEqual({ kind: 'gist', sender: 'anya', newest: true });
  });
});
