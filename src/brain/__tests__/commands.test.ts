import { matchCommand, normalize, parseNumber, Command } from '../commands';

function expectCommand(said: string, expected: Command | null) {
  expect({ said, cmd: matchCommand(said) }).toEqual({ said, cmd: expected });
}

describe('normalize', () => {
  it('lowercases and strips recognizer punctuation', () => {
    expect(normalize('Check my email.')).toBe('check my email');
    expect(normalize('What’s new?')).toBe("what's new");
    expect(normalize('Email sarah@gmail.com.')).toBe('email sarah@gmail.com');
  });
});

describe('parseNumber', () => {
  it('reads digits, words and ordinals as 1-based numbers', () => {
    expect(parseNumber('3')).toBe(3);
    expect(parseNumber('3rd')).toBe(3);
    expect(parseNumber('third')).toBe(3);
    expect(parseNumber('twelve')).toBe(12);
    expect(parseNumber('banana')).toBeUndefined();
  });
});

describe('matchCommand', () => {
  it('checks the inbox', () => {
    for (const s of [
      'check my email', 'Check my emails.', 'read my emails', 'any new emails?', 'do I have any new email',
      'inbox', "what's new", 'go through my inbox', 'read me my emails', 'Hey Tyto, check my email please',
      'unread emails', 'read all my emails', 'check email',
    ]) expectCommand(s, { kind: 'check_inbox' });
  });

  it('opens an email by position', () => {
    expectCommand('number three', { kind: 'open', index: 2 });
    expectCommand('the third one', { kind: 'open', index: 2 });
    expectCommand('read the second email', { kind: 'open', index: 1 });
    expectCommand('5', { kind: 'open', index: 4 });
    expectCommand('open number 12', { kind: 'open', index: 11 });
    expectCommand('first', { kind: 'open', index: 0 });
    expectCommand('number to', { kind: 'open', index: 1 });
    expectCommand('number for', { kind: 'open', index: 3 });
  });

  it('finds email by sender and topic', () => {
    expectCommand('read the email from Sarah', { kind: 'find', sender: 'sarah' });
    expectCommand('the one from sarah jones', { kind: 'find', sender: 'sarah jones' });
    expectCommand("read Sarah's latest email", { kind: 'find', sender: 'sarah' });
    expectCommand('anything from my mom', { kind: 'gist', sender: 'mom' });
    expectCommand('what did he actually say', { kind: 'reread' });
    expectCommand('what exactly did she say', { kind: 'reread' });
    expectCommand('read me the exact words', { kind: 'reread' });
    expectCommand('what did alex actually say', { kind: 'find', sender: 'alex' });
    // A yes-or-no question is answered with the newest one's main point.
    expectCommand('did Sarah reply', { kind: 'gist', sender: 'sarah', newest: true });
    expectCommand('has Alex emailed me back yet', { kind: 'gist', sender: 'alex', newest: true });
    expectCommand('emails from amazon', { kind: 'find', sender: 'amazon' });
    expectCommand('find the email about the lease', { kind: 'find', about: 'lease' });
    expectCommand('emails from Sarah about dinner', { kind: 'find', sender: 'sarah', about: 'dinner' });
    expectCommand('anything about my flight to Paris', { kind: 'find', about: 'flight to paris' });
    expectCommand('did the landlord reply about the deposit', { kind: 'find', sender: 'landlord', about: 'deposit' });
    expectCommand('search for invoices from amazon', { kind: 'find', sender: 'amazon', about: 'invoices' });
    expectCommand('find my flight confirmation', { kind: 'find', about: 'flight confirmation' });
    expectCommand("sarah's email about the party", { kind: 'find', sender: 'sarah', about: 'party' });
  });

  it('opens the latest email and the current one', () => {
    expectCommand('read my latest email', { kind: 'open_latest' });
    expectCommand("what's the most recent message", { kind: 'open_latest' });
    expectCommand('open it', { kind: 'open_current' });
    expectCommand('read it to me', { kind: 'open_current' });
    expectCommand('read that one', { kind: 'open_current' });
    expectCommand('read it again', { kind: 'reread' });
    expectCommand('read the whole thing', { kind: 'reread' });
  });

  it('navigates', () => {
    expectCommand('next', { kind: 'next' });
    expectCommand('skip this one', { kind: 'next' });
    expectCommand('go back', { kind: 'previous' });
    expectCommand('more', { kind: 'continue' });
    expectCommand('keep reading', { kind: 'continue' });
    expectCommand('tell me more', { kind: 'continue' });
  });

  it('replies', () => {
    expectCommand('reply', { kind: 'reply' });
    expectCommand('reply to this one', { kind: 'reply' });
    expectCommand('reply saying sounds good', { kind: 'reply', body: 'sounds good' });
    expectCommand("tell them I'll be there at six", { kind: 'reply', body: "i'll be there at six" });
    expectCommand("let her know I'm running late", { kind: 'reply', body: "i'm running late" });
    expectCommand('reply to Sarah saying yes', { kind: 'reply', to: 'sarah', body: 'yes' });
    expectCommand('reply to alex', { kind: 'reply', to: 'alex' });
  });

  it('composes', () => {
    expectCommand('send an email to Sarah about dinner', { kind: 'compose', to: 'sarah', body: 'dinner' });
    expectCommand('send Sarah an email about dinner', { kind: 'compose', to: 'sarah', body: 'dinner' });
    expectCommand('email Sarah', { kind: 'compose', to: 'sarah' });
    expectCommand("email mom saying I'll call tonight", { kind: 'compose', to: 'mom', body: "i'll call tonight" });
    expectCommand('write an email', { kind: 'compose' });
    expectCommand('send a message to manu saying the meeting moved', { kind: 'compose', to: 'manu', body: 'the meeting moved' });
    expectCommand('compose a new email', { kind: 'compose' });
    expectCommand('email sarah@gmail.com', { kind: 'compose', to: 'sarah@gmail.com' });
  });

  it('archives, trashes and undoes', () => {
    expectCommand('archive', { kind: 'archive' });
    expectCommand('archive it', { kind: 'archive' });
    expectCommand('delete this one', { kind: 'trash' });
    expectCommand('move it to the trash', { kind: 'trash' });
    expectCommand('undo', { kind: 'undo' });
  });

  it('keeps data commands distinct from deleting an email', () => {
    expectCommand('delete my data', { kind: 'delete_data' });
    expectCommand('forget me', { kind: 'delete_data' });
    expectCommand('sign out', { kind: 'sign_out' });
    expectCommand('log me out of gmail', { kind: 'sign_out' });
    expectCommand('is my email private', { kind: 'privacy' });
    expectCommand('cancel my subscription', { kind: 'subscription' });
    expectCommand('manage subscription', { kind: 'subscription' });
  });

  it('handles voice settings', () => {
    expectCommand('faster', { kind: 'faster' });
    expectCommand("you're too slow", { kind: 'faster' });
    expectCommand('slow down', { kind: 'slower' });
    expectCommand('change your voice', { kind: 'change_voice' });
    expectCommand('switch voices', { kind: 'change_voice' });
  });

  it('handles conversation words', () => {
    expectCommand('yes', { kind: 'yes' });
    expectCommand('Yes please.', { kind: 'yes' });
    expectCommand('please', { kind: 'yes' });
    expectCommand('no thanks', { kind: 'no' });
    expectCommand('thank you', { kind: 'thanks' });
    expectCommand('goodbye', { kind: 'goodbye' });
    expectCommand("that's all", { kind: 'goodbye' });
    expectCommand('stop', { kind: 'pause' });
    expectCommand('hello', { kind: 'greeting' });
    expectCommand('hey', { kind: 'greeting' });
    expectCommand('what can you do', { kind: 'help' });
    expectCommand('say that again', { kind: 'repeat' });
  });

  it('leaves real sentences for the AI', () => {
    expectCommand('what is the weather like', null);
    expectCommand('find the receipt from my flight last month', null);
    expectCommand('send an email to the person who wrote about the lease', null);
  });

  it('opens a reply when the person stops right after the lead-in ("Reply saying", "Tell him")', () => {
    for (const s of ['Reply saying', 'reply to him saying', 'Respond saying', 'write back saying', 'answer them saying',
      'reply and say', 'Tell him', 'let her know', 'let them know that', 'tell them that']) {
      expectCommand(s, { kind: 'reply' });
    }
  });

  it('keeps a body that follows a pronoun with no joining word', () => {
    expectCommand('Reply to him I can meet Thursday at four', { kind: 'reply', body: 'i can meet thursday at four' });
    expectCommand('Answer her saying I can meet Thursday', { kind: 'reply', body: 'i can meet thursday' });
    // A named person is still a recipient, never a body.
    expectCommand('Reply to Dana', { kind: 'reply', to: 'dana' });
    // Words about which email are never taken as the reply's text.
    for (const s of ['answer her email from yesterday', 'reply to them first thing tomorrow', 'reply to him latest one']) {
      const cmd = matchCommand(s);
      expect({ s, body: cmd && 'body' in cmd ? cmd.body : undefined }).toEqual({ s, body: undefined });
    }
  });
});

