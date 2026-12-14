import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMMAND_PREFIX,
  MAX_COMMAND_PREFIX_LENGTH,
  formatPrefixUsage,
  parsePrefixCommand,
  validateCommandPrefix,
} from '../src/prefix-parser.js';

describe('Prefix Command Parser & Validator', () => {
  it('defaults to "boo" with max length 10', () => {
    expect(DEFAULT_COMMAND_PREFIX).toBe('boo');
    expect(MAX_COMMAND_PREFIX_LENGTH).toBe(10);
  });

  it('validates and normalizes valid prefixes while rejecting invalid ones', () => {
    expect(validateCommandPrefix('boo')).toEqual({ ok: true, value: 'boo' });
    expect(validateCommandPrefix('  Boo  ')).toEqual({ ok: true, value: 'boo' });
    expect(validateCommandPrefix('!')).toEqual({ ok: true, value: '!' });
    expect(validateCommandPrefix('n!')).toEqual({ ok: true, value: 'n!' });
    expect(validateCommandPrefix('bong_ngoo')).toEqual({ ok: true, value: 'bong_ngoo' });

    expect(validateCommandPrefix('').ok).toBe(false);
    expect(validateCommandPrefix('   ').ok).toBe(false);
    expect(validateCommandPrefix('a b').ok).toBe(false);
    expect(validateCommandPrefix('12345678901').ok).toBe(false);
    expect(validateCommandPrefix('@everyone').ok).toBe(false);
    expect(validateCommandPrefix('boo@').ok).toBe(false);
    expect(validateCommandPrefix('<@123>').ok).toBe(false);
    expect(validateCommandPrefix('`boo`').ok).toBe(false);
  });

  it('parses word prefixes (like "boo") case-insensitively with word-boundary safety', () => {
    expect(parsePrefixCommand('boo', 'boo')).toEqual({ command: '', args: [], rawArgs: '' });
    expect(parsePrefixCommand('  BOO  ', 'boo')).toEqual({ command: '', args: [], rawArgs: '' });
    expect(parsePrefixCommand('boo help', 'boo')).toEqual({
      command: 'help',
      args: [],
      rawArgs: '',
    });
    expect(parsePrefixCommand('Boo   prefix   !', 'boo')).toEqual({
      command: 'prefix',
      args: ['!'],
      rawArgs: '!',
    });
    expect(parsePrefixCommand('boo profile <@123456>', 'boo')).toEqual({
      command: 'profile',
      args: ['<@123456>'],
      rawArgs: '<@123456>',
    });

    // Must NOT match normal English/Vietnamese words starting with "boo"
    expect(parsePrefixCommand('book', 'boo')).toBeNull();
    expect(parsePrefixCommand('boom!!', 'boo')).toBeNull();
    expect(parsePrefixCommand('booking event', 'boo')).toBeNull();
    expect(parsePrefixCommand('hello boo', 'boo')).toBeNull();
    expect(parsePrefixCommand('', 'boo')).toBeNull();
  });

  it('accepts compact commands after a word prefix without matching ordinary chat', () => {
    expect(parsePrefixCommand('BooHELP prefix')).toEqual({
      command: 'help', args: ['prefix'], rawArgs: 'prefix',
    });
    expect(parsePrefixCommand('xhelp', 'x')?.command).toBe('help');
    expect(parsePrefixCommand('xping', 'x')?.command).toBe('ping');
    expect(parsePrefixCommand('xin chào', 'x')).toBeNull();
    expect(parsePrefixCommand('xhelpful', 'x')).toBeNull();
    expect(parsePrefixCommand('booking')).toBeNull();
  });

  it('parses symbol prefixes (like "!" or ".") with or without space', () => {
    expect(parsePrefixCommand('!help', '!')).toEqual({
      command: 'help',
      args: [],
      rawArgs: '',
    });
    expect(parsePrefixCommand('! help', '!')).toEqual({
      command: 'help',
      args: [],
      rawArgs: '',
    });
    expect(parsePrefixCommand('!prefix boo', '!')).toEqual({
      command: 'prefix',
      args: ['boo'],
      rawArgs: 'boo',
    });
    expect(parsePrefixCommand('!', '!')).toEqual({ command: '', args: [], rawArgs: '' });
    expect(parsePrefixCommand('.class', '.')).toEqual({
      command: 'class',
      args: [],
      rawArgs: '',
    });
    expect(parsePrefixCommand('n!top', 'n!')).toEqual({
      command: 'top',
      args: [],
      rawArgs: '',
    });
  });

  it('formats prefix usage cleanly for both word and symbol prefixes', () => {
    expect(formatPrefixUsage('boo', 'help')).toBe('boo help');
    expect(formatPrefixUsage('!', 'help')).toBe('!help');
    expect(formatPrefixUsage('n!', 'class')).toBe('n!class');
  });
});
