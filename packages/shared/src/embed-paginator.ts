const DISCORD_MAX_FIELD_CHARS = 1024;
const DEFAULT_MAX_FIELD_CHARS = 1000;
const DEFAULT_MAX_EMBED_CHARS = 5600;
const DEFAULT_MAX_FIELDS_PER_EMBED = 25;
const DEFAULT_OVERHEAD_CHARS = 400;

export interface GroupFieldsOptions {
  maxEmbedChars?: number;
  maxFieldsPerEmbed?: number;
  overheadChars?: number;
}

function truncateLine(line: string, maxChars: number): string {
  if (line.length <= maxChars) {
    return line;
  }
  if (maxChars <= 1) {
    return '…'.slice(0, maxChars);
  }
  return `${line.slice(0, maxChars - 1)}…`;
}

/**
 * Split roster lines on newline boundaries so every chunk stays within Discord's field limit.
 */
export function chunkEmbedLines(
  lines: readonly string[],
  maxFieldChars = DEFAULT_MAX_FIELD_CHARS,
): string[] {
  if (lines.length === 0) {
    return [];
  }

  const limit = Math.max(1, Math.min(Math.floor(maxFieldChars), DISCORD_MAX_FIELD_CHARS));
  const chunks: string[] = [];
  let current: string | null = null;

  for (const rawLine of lines) {
    const line = truncateLine(rawLine, limit);
    if (current === null) {
      current = line;
    } else if (current.length + 1 + line.length <= limit) {
      current = `${current}\n${line}`;
    } else {
      chunks.push(current);
      current = line;
    }
  }

  if (current !== null) {
    chunks.push(current);
  }

  return chunks;
}

/**
 * Group Discord embed fields into buckets respecting field-count and total character caps.
 */
export function groupFieldsIntoEmbedBuckets<T extends { name: string; value: string }>(
  fields: readonly T[],
  options: GroupFieldsOptions = {},
): T[][] {
  if (fields.length === 0) {
    return [];
  }

  const maxEmbedChars = Math.max(
    1,
    Math.floor(options.maxEmbedChars ?? DEFAULT_MAX_EMBED_CHARS),
  );
  const maxFieldsPerEmbed = Math.max(
    1,
    Math.floor(options.maxFieldsPerEmbed ?? DEFAULT_MAX_FIELDS_PER_EMBED),
  );
  const overheadChars = Math.max(
    0,
    Math.floor(options.overheadChars ?? DEFAULT_OVERHEAD_CHARS),
  );

  const buckets: T[][] = [];
  let currentBucket: T[] = [];
  let currentChars = overheadChars;

  for (const field of fields) {
    const fieldChars = field.name.length + field.value.length;
    if (
      currentBucket.length > 0 &&
      (currentBucket.length >= maxFieldsPerEmbed || currentChars + fieldChars > maxEmbedChars)
    ) {
      buckets.push(currentBucket);
      currentBucket = [];
      currentChars = overheadChars;
    }
    currentBucket.push(field);
    currentChars += fieldChars;
  }

  if (currentBucket.length > 0) {
    buckets.push(currentBucket);
  }

  return buckets;
}
