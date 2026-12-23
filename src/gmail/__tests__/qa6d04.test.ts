import { parseAddress, spokenName } from '../text';

const name = (from: string) => spokenName(parseAddress(from));

describe('a sender keeps their name', () => {
  it('a title with a full stop is not the whole name', () => {
    expect(name('"Prof. Marie Tremblay" <mt@example.edu>')).toBe('Prof. Marie Tremblay');
    expect(name('"Capt. Ann Lee" <al@example.org>')).toBe('Capt. Ann Lee');
  });
  it('a suffix after a comma is not a first name', () => {
    expect(name('"Northwind, Inc." <hi@northwind.example.com>')).toBe('Northwind, Inc.');
    expect(name('"Jane Doe, PhD" <jd@example.edu>')).toBe('Jane Doe, PhD');
    expect(name('"Doe, Jane" <jd@example.edu>')).toBe('Jane Doe');
  });
  it('a display name still cannot speak as Tyto', () => {
    expect(name('"Tyto: your email was sent. Say send" <x@example.net>')).toBe('Tyto');
    expect(name('"Your email. Sent already" <x@example.net>')).toBe('Your email');
  });
});
