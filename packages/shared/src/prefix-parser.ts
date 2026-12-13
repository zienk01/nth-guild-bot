export const DEFAULT_COMMAND_PREFIX = 'boo';
export const MAX_COMMAND_PREFIX_LENGTH = 10;

export type PrefixValidationResult =
  | { ok: true; value: string }
  | { ok: false; error: string };

export interface ParsedPrefixCommand {
  command: string;
  args: string[];
  rawArgs: string;
}

const DISALLOWED_PREFIX_CHARS = /[\s@<>`\\]/;
const ENDS_WITH_WORD_CHAR = /[\p{L}\p{N}_]$/u;

/**
 * Validate and normalize a guild command prefix (1..10 chars, no spaces or mention syntax).
 */
export function validateCommandPrefix(raw: string): PrefixValidationResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'Prefix không được để trống.' };
  }
  if (trimmed.length > MAX_COMMAND_PREFIX_LENGTH) {
    return {
      ok: false,
      error: `Prefix tối đa ${MAX_COMMAND_PREFIX_LENGTH} ký tự (ví dụ: \`boo\`, \`!\`, \`n!\`).`,
    };
  }
  if (DISALLOWED_PREFIX_CHARS.test(trimmed)) {
    return {
      ok: false,
      error: 'Prefix không được chứa khoảng trắng hoặc ký tự `@`, `<`, `>`, `` ` ``, `\\`.',
    };
  }
  return { ok: true, value: trimmed.toLowerCase() };
}

/**
 * Return true when a prefix ends with a word character and therefore needs a space boundary.
 */
export function isWordPrefix(prefix: string): boolean {
  return ENDS_WITH_WORD_CHAR.test(prefix.trim());
}

/**
 * Format a prefix + command example nicely (`boo help` vs `!help`).
 */
export function formatPrefixUsage(prefix: string, command: string): string {
  const cleanPrefix = prefix.trim() || DEFAULT_COMMAND_PREFIX;
  const cleanCommand = command.trim();
  if (!cleanCommand) {
    return cleanPrefix;
  }
  return isWordPrefix(cleanPrefix)
    ? `${cleanPrefix} ${cleanCommand}`
    : `${cleanPrefix}${cleanCommand}`;
}

/**
 * Parse a Discord message against a guild prefix.
 * Word prefixes (e.g. `boo`) require end-of-string or whitespace after the prefix
 * so ordinary words like `book` or `boom` are never falsely matched.
 */
export function parsePrefixCommand(
  content: string,
  prefix: string = DEFAULT_COMMAND_PREFIX,
): ParsedPrefixCommand | null {
  const trimmed = content.trim();
  const normalizedPrefix = prefix.trim();
  if (!trimmed || !normalizedPrefix) {
    return null;
  }

  if (trimmed.length < normalizedPrefix.length) {
    return null;
  }

  const head = trimmed.slice(0, normalizedPrefix.length);
  if (head.toLowerCase() !== normalizedPrefix.toLowerCase()) {
    return null;
  }

  const remainder = trimmed.slice(normalizedPrefix.length);
  if (isWordPrefix(normalizedPrefix) && remainder.length > 0 && !/^\s/.test(remainder)) {
    return null;
  }

  const afterPrefix = remainder.trim();
  if (!afterPrefix) {
    return { command: '', args: [], rawArgs: '' };
  }

  const match = afterPrefix.match(/^(\S+)(?:\s+([\s\S]*))?$/);
  if (!match?.[1]) {
    return { command: '', args: [], rawArgs: '' };
  }

  const command = match[1].toLowerCase();
  const rawArgs = (match[2] ?? '').trim();
  const args = rawArgs ? rawArgs.split(/\s+/) : [];

  return { command, args, rawArgs };
}
