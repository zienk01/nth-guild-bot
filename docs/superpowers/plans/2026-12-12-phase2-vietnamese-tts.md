# Phase 2: Voice Text-to-Speech Tiếng Việt (TTSVoice) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add production-grade Vietnamese Text-to-Voice (`!auto`, `!leave`, `/tts`) with 2026 Discord Voice DAVE E2EE + AEAD support, Edge Neural TTS (`vi-VN-HoaiMyNeural` / `vi-VN-NamMinhNeural`) + automatic Google TTS fallback, Nghịch Thủy Hàn slang pronunciation dictionary, per-guild FIFO queue, and idle auto-disconnect.

**Architecture:** Plugs directly into Phase 1's `apps/bot` and `packages/db` (`tts_settings`, `tts_dictionary`). Pure text sanitization + slang substitution lives in `packages/shared`; audio synthesis sits behind a swappable `TTSProvider` adapter; voice connections and per-guild FIFO playback run in `apps/bot/src/services/tts.service.ts` with health metrics reported to `RuntimeDiagnostics` (`127.0.0.1:3099/debug/status`).

**Tech Stack:** `@discordjs/voice@^0.19.2`, `@snazzah/davey@^0.2.1`, `libsodium-wrappers@^0.8.4`, `opusscript@^0.1.1`, `prism-media@^1.3.5`, `ffmpeg-static@^5.3.0`, `msedge-tts@^2.1.1`, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-12-nth-discord-bot-design.md` (Section 3 & Module 4)

## Global Constraints

- MUST install `@discordjs/voice@^0.19.2`, `@snazzah/davey@^0.2.1`, `libsodium-wrappers@^0.8.4`, `opusscript@^0.1.1`, `ffmpeg-static@^5.3.0` — NEVER use `tweetnacl` or require native C++ compilation on Windows.
- Stream audio buffers via memory streams into `createAudioResource` — NEVER leave temporary `.mp3` files on disk.
- Per-guild FIFO queue capped at 20 items; auto-disconnect after `idle_disconnect_secs` (default 300s) when no non-bot human remains in the Voice channel.
- Default voices: `vi-VN-HoaiMyNeural` (nữ) and `vi-VN-NamMinhNeural` (nam); auto fallback to Google TTS if Microsoft Edge returns `403` (`Sec-MS-GEC` rotation) or timeout.

## Review Focus

1. **Microsoft Edge TTS `403 Forbidden` / 0-byte audio:** `TTSProviderChain` must treat 0-byte streams as failure and fall back to Google TTS automatically, pinned in Task 2 tests.
2. **Discord Voice `4017` / broken DAVE dependency check:** Startup diagnostics and `smoke:tts` must assert `@snazzah/davey` and `libsodium-wrappers` load cleanly alongside `ffmpeg-static`, pinned in Task 2 & Task 3 tests.
3. **Spamming URLs, custom emojis `<:thiet_y:123>`, code blocks, or 1,500-char walls of text in Auto-TTS channel:** Sanitizer must strip URLs/code/emojis, replace `<@id>` with display name, expand NTH slang (`bc`, `tv`, `ty`, `hh`, `tm`), skip ignored prefixes (`!`, `/`, `.`), and cap output at `max_chars` (default 250), pinned in Task 1 tests.
4. **Concurrent messages causing `Already playing audio` or overlapping voices:** Per-guild FIFO queue must serialize playback strictly one utterance at a time and skip cleanly without stalling remaining items, pinned in Task 3 tests.
5. **Bot stranded in an empty Voice channel overnight:** `voiceStateUpdate` must start/cancel an idle timer per guild and disconnect cleanly when the last human leaves, pinned in Task 3 tests.

---

### Task 1: Vietnamese Text Sanitizer & Nghịch Thủy Hàn Slang Dictionary

**Files:**
- Create: `packages/shared/src/tts-sanitizer.ts`
- Modify: `packages/shared/src/index.ts`, `packages/db/src/seed.ts` (add default NTH TTS slang entries)
- Test: `packages/shared/tests/tts-sanitizer.test.ts`

**Interfaces:**
- Consumes: none
- Produces:
  - `DEFAULT_NTH_TTS_SLANG: ReadonlyArray<{ slang: string; spokenText: string }>`
  - `sanitizeTtsText(raw: string, options: { dictionary: Map<string, string>; mentionNames: Map<string, string>; ignoredPrefixes: string[]; maxChars: number }): string | null`

- [ ] **Step 1: Write failing tests for prefix skipping, URL/emoji/code stripping, mention expansion, NTH slang expansion, and 250-char cap**

```ts
// packages/shared/tests/tts-sanitizer.test.ts
import { describe, it, expect } from 'vitest';
import { sanitizeTtsText, DEFAULT_NTH_TTS_SLANG } from '../src/tts-sanitizer.js';

describe('Vietnamese TTS Sanitizer', () => {
  const dict = new Map(DEFAULT_NTH_TTS_SLANG.map((d) => [d.slang, d.spokenText]));

  it('returns null for ignored prefixes or URL-only messages', () => {
    expect(sanitizeTtsText('!auto', { dictionary: dict, mentionNames: new Map(), ignoredPrefixes: ['!', '/'], maxChars: 250 })).toBeNull();
    expect(sanitizeTtsText('https://example.com/abc', { dictionary: dict, mentionNames: new Map(), ignoredPrefixes: ['!'], maxChars: 250 })).toBeNull();
  });

  it('expands NTH slang word-safely, resolves mentions, strips custom emojis, and caps length', () => {
    const out = sanitizeTtsText(
      '<@123> ơi tối nay bc nhớ mang tv và ty nha <:thiet_y:999>',
      { dictionary: dict, mentionNames: new Map([['123', 'Viên']]), ignoredPrefixes: ['!'], maxChars: 250 },
    );
    expect(out).toBe('Viên ơi tối nay bang chiến nhớ mang tố vấn và thiết y nha');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- packages/shared/tests/tts-sanitizer.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement `tts-sanitizer.ts` and seed default NTH slang (`bc`, `tv`, `ty`, `hh`, `tm`, `tt`, `cl`, `ln`, `hc`, `tl`, `tq`, `pt`, `cluc`)**

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npm run typecheck && npm test -- packages/shared/tests/tts-sanitizer.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/tts-sanitizer.ts packages/shared/src/index.ts packages/db/src/seed.ts packages/shared/tests/tts-sanitizer.test.ts
git commit -m "feat(tts): add Vietnamese text sanitizer and Nghịch Thủy Hàn slang dictionary"
```

---

### Task 2: `TTSProvider` Chain (`msedge-tts` V2 + Google TTS Fallback) & `smoke:tts`

**Files:**
- Create: `apps/bot/src/services/tts-provider.ts`
- Create: `apps/bot/src/scripts/smoke-tts.ts`
- Modify: `apps/bot/package.json` (add voice/TTS dependencies + `smoke:tts` script)
- Test: `apps/bot/tests/tts-provider.test.ts`

**Interfaces:**
- Consumes: `msedge-tts@^2.1.1`, `createLogger`
- Produces:
  - `TTSProvider` interface (`name: string`, `synthesize(text: string, voice: string, rate?: string): Promise<Buffer>`)
  - `FallbackTtsProvider` class (tries primary -> fallback on HTTP 403 / timeout / 0-byte buffer)

- [ ] **Step 1: Write failing tests verifying automatic fallback on HTTP 403 and 0-byte buffer**

```ts
// apps/bot/tests/tts-provider.test.ts
import { describe, it, expect, vi } from 'vitest';
import { FallbackTtsProvider } from '../src/services/tts-provider.js';

describe('TTSProvider Fallback Chain', () => {
  it('falls back to Google TTS when Edge TTS returns 403 or empty buffer', async () => {
    const primary = { name: 'edge', synthesize: vi.fn().mockResolvedValue(Buffer.alloc(0)) };
    const secondary = { name: 'google', synthesize: vi.fn().mockResolvedValue(Buffer.from([1, 2, 3, 4])) };
    const chain = new FallbackTtsProvider([primary, secondary], makeSilentLogger());
    const res = await chain.synthesize('Xin chào bang hội', 'vi-VN-HoaiMyNeural');
    expect(res.provider).toBe('google');
    expect(res.audio.byteLength).toBe(4);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- apps/bot/tests/tts-provider.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement `tts-provider.ts` and live `smoke-tts.ts` (asserts DAVE + libsodium + ffmpeg-static load AND synthesizes real Vietnamese audio > 1,000 bytes)**

- [ ] **Step 4: Run unit test and live `smoke:tts`**

Run: `npm run typecheck && npm test -- apps/bot/tests/tts-provider.test.ts && npm run smoke:tts`
Expected: PASS (`edge` or `google` synthesized Vietnamese audio > 1,000 bytes, DAVE + sodium + ffmpeg-static OK)

- [ ] **Step 5: Commit**

```bash
git add apps/bot/package.json apps/bot/src/services/tts-provider.ts apps/bot/src/scripts/smoke-tts.ts apps/bot/tests/tts-provider.test.ts
git commit -m "feat(tts): add Edge Neural TTS V2 provider with Google TTS fallback and smoke:tts"
```

---

### Task 3: Per-Guild FIFO Voice Queue, DAVE E2EE Player, `/tts`, `!auto`/`!leave` & Idle Auto-Disconnect

**Files:**
- Create: `apps/bot/src/services/tts.service.ts`
- Create: `apps/bot/src/commands/tts.ts`
- Create: `apps/bot/src/events/voiceStateUpdate.ts`
- Modify: `apps/bot/src/events/messageCreate.ts` (or create for `!auto`, `!leave`, and auto-TTS channel forwarding), `apps/bot/src/commands/index.ts`, `apps/bot/src/index.ts`
- Test: `apps/bot/tests/tts.service.test.ts`

**Interfaces:**
- Consumes: `sanitizeTtsText`, `FallbackTtsProvider`, `ttsSettings`, `ttsDictionary`, `RuntimeDiagnostics`
- Produces:
  - `TtsVoiceManager` class (`joinAndBindAuto`, `enqueueSpeech`, `skip`, `clearQueue`, `leave`, `handleVoiceStateUpdate`, `getDiagnostics`)

- [ ] **Step 1: Write failing tests for strict per-guild FIFO queue cap (20), skip recovery, and idle auto-disconnect timer**

```ts
// apps/bot/tests/tts.service.test.ts
import { describe, it, expect, vi } from 'vitest';
import { GuildSpeechQueue } from '../src/services/tts.service.js';

describe('Per-Guild FIFO Speech Queue', () => {
  it('plays queued utterances sequentially and caps queue at 20 items', async () => {
    const order: string[] = [];
    const q = new GuildSpeechQueue({
      maxSize: 20,
      playItem: async (item) => { order.push(item.text); },
    });
    for (let i = 0; i < 25; i++) q.enqueue({ text: `msg-${i}`, voice: 'vi-VN-HoaiMyNeural' });
    await q.drain();
    expect(order).toHaveLength(20);
    expect(order[0]).toBe('msg-0');
    expect(order[19]).toBe('msg-19');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- apps/bot/tests/tts.service.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement `tts.service.ts` (`joinVoiceChannel` + `createAudioPlayer` + `ffmpeg-static` PCM/Opus stream + idle disconnect timer), `/tts` (`auto`, `say`, `leave`, `skip`, `voice`, `dict add|list|remove`), `!auto`/`!leave`, and `voiceStateUpdate`**

- [ ] **Step 4: Run full test suite and typecheck**

Run: `npm run typecheck && npm test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/bot/src/services/tts.service.ts apps/bot/src/commands/tts.ts apps/bot/src/events/voiceStateUpdate.ts apps/bot/src/events/messageCreate.ts apps/bot/src/commands/index.ts apps/bot/src/index.ts apps/bot/tests/tts.service.test.ts
git commit -m "feat(tts): complete Phase 2 with DAVE E2EE voice player, per-guild FIFO queue, and !auto/!leave"
```
