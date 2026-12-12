# Phase 3: AI Chat Bang Hội (Welcome & `@tag` Context Reply) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a context-aware Nghịch Thủy Hàn guild AI assistant that welcomes new server members (`Events.GuildMemberAdd`) and replies naturally when `@tagged` or replied to, powered by `@google/genai` (`gemini-2.5-flash`) with automatic Cloudflare Workers AI fallback, reply-chain history, lightweight guild DB context injection, per-user cooldowns, and strict mention safety.

**Architecture:** Provider adapter (`AIProvider`) separates LLM transport (Gemini 2.5 Flash primary, Cloudflare Workers AI fallback) from guild prompt assembly (`buildGuildContextSnippet` cached 60s, zero private admin notes) and Discord event listeners (`guildMemberAdd`, `messageCreate`). Reports provider health, fallback count, and rate-limit hits to `RuntimeDiagnostics`.

**Tech Stack:** `@google/genai@^3.9.0` (`gemini-2.5-flash`), Cloudflare Workers AI REST API (`@cf/meta/llama-3.1-8b-instruct`), `discord.js@^14.28.1`, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-12-nth-discord-bot-design.md` (Section 3 & Module 5)

## Global Constraints

- MUST use official `@google/genai@^3.9.0` with `gemini-2.5-flash` — NEVER use deprecated `@google/generative-ai` or `gemini-1.5-flash`.
- Every AI-generated Discord message MUST set `allowedMentions: { parse: [], repliedUser: true }` so LLM output can NEVER ping `@everyone`, `@here`, or roles.
- Never inject private Officer notes, absence reasons, or secret keys into `buildGuildContextSnippet`.
- Split replies longer than 1,900 characters cleanly across chunks without breaking Discord's 2,000-character limit.

## Review Focus

1. **Prompt injection attempting `@everyone` or role ping:** Verified via `allowedMentions: { parse: [], repliedUser: true }` assertion in Task 2 tests.
2. **Gemini API `429` quota exhaustion:** `FallbackAiProvider` must seamlessly switch to Cloudflare Workers AI (and return a polite Vietnamese fallback message if both fail), pinned in Task 1 tests.
3. **Deleted parent message in a deep reply chain (`message.reference`):** Reply-chain walker must terminate gracefully without throwing `Unknown Message` and use the available messages up to max 8, pinned in Task 1 tests.
4. **Bot replying to itself, other bots, or `@everyone` pings:** Listener must ignore `author.bot`, ignore `@everyone`/`@here` mentions without direct bot mention, and enforce per-user cooldown (default 8s), pinned in Task 2 tests.
5. **Privacy leak in guild context injection:** Context builder must include ONLY public upcoming event summary + asking user's own IGN/class/season points (never other members' absence notes or admin logs), pinned in Task 1 tests.

---

### Task 1: `AIProvider` Chain (Gemini 2.5 Flash + Cloudflare Workers AI), Reply-Chain LRU & Guild Context Injection + `smoke:ai`

**Files:**
- Create: `apps/bot/src/services/ai-provider.ts`
- Create: `apps/bot/src/services/ai-context.service.ts`
- Create: `apps/bot/src/scripts/smoke-ai.ts`
- Modify: `apps/bot/package.json` (add `@google/genai@^3.9.0` + `smoke:ai`)
- Test: `apps/bot/tests/ai-provider.test.ts`

**Interfaces:**
- Consumes: `events`, `memberProfiles`, `gameClasses`, `guildPointLedger` from `@nth/db`, `RuntimeDiagnostics`
- Produces:
  - `FallbackAiProvider.generateReply(input: { systemInstruction: string; messages: ChatTurn[] }): Promise<{ text: string; provider: string }>`
  - `walkReplyChain(startMessage, options: { maxDepth: number; cache: Map<string, CachedMsg> }): Promise<ChatTurn[]>`
  - `buildGuildContextSnippet(db, guildId: string, userId: string): Promise<string>` (60s TTL cache for guild event snapshot)
  - `splitDiscordMessage(text: string, maxLen?: number): string[]`

- [ ] **Step 1: Write failing tests for Gemini -> Cloudflare fallback, broken reply chain tolerance, context privacy boundary, and 1,900-char splitting**

```ts
// apps/bot/tests/ai-provider.test.ts
import { describe, it, expect, vi } from 'vitest';
import { FallbackAiProvider, splitDiscordMessage } from '../src/services/ai-provider.js';
import { walkReplyChain } from '../src/services/ai-context.service.js';

describe('AI Provider & Reply Context', () => {
  it('falls back to Cloudflare Workers AI when Gemini returns 429', async () => {
    const gemini = { name: 'gemini', generate: vi.fn().mockRejectedValue({ status: 429 }) };
    const cf = { name: 'cloudflare', generate: vi.fn().mockResolvedValue('Chào huynh đài!') };
    const chain = new FallbackAiProvider([gemini, cf], makeSilentLogger());
    const res = await chain.generateReply({ systemInstruction: 'sys', messages: [{ role: 'user', content: 'hi' }] });
    expect(res).toEqual({ text: 'Chào huynh đài!', provider: 'cloudflare' });
  });

  it('stops gracefully when a parent message in reply chain was deleted', async () => {
    const msg = {
      id: 'm2', author: { id: 'u1', bot: false, displayName: 'A' }, content: 'Tiếp đi',
      reference: { messageId: 'm1' },
      channel: { messages: { fetch: vi.fn().mockRejectedValue(new Error('Unknown Message')) } },
    };
    const turns = await walkReplyChain(msg as any, { maxDepth: 8, cache: new Map(), botUserId: 'bot' });
    expect(turns).toHaveLength(1);
    expect(turns[0].content).toContain('Tiếp đi');
  });

  it('splits 4200-char LLM response into chunks <= 1900 chars', () => {
    const chunks = splitDiscordMessage('a'.repeat(4200), 1900);
    expect(chunks.length).toBe(3);
    expect(chunks.every((c) => c.length <= 1900)).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- apps/bot/tests/ai-provider.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement `ai-provider.ts`, `ai-context.service.ts`, and `smoke-ai.ts`**
  - `GeminiProvider` uses `new GoogleGenAI({ apiKey })` and `ai.models.generateContent({ model: 'gemini-2.5-flash', ... })`.
  - `CloudflareWorkersAiProvider` posts to `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npm run typecheck && npm test -- apps/bot/tests/ai-provider.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/bot/package.json apps/bot/src/services/ai-provider.ts apps/bot/src/services/ai-context.service.ts apps/bot/src/scripts/smoke-ai.ts apps/bot/tests/ai-provider.test.ts
git commit -m "feat(ai): add Gemini 2.5 Flash + Cloudflare Workers AI fallback, reply-chain cache, and guild context"
```

---

### Task 2: `guildMemberAdd` Welcome, `@tag`/Reply Handler, Cooldown, Mention Guard & `/ai config`

**Files:**
- Create: `apps/bot/src/services/ai-chat.service.ts`
- Create: `apps/bot/src/events/guildMemberAdd.ts`
- Create: `apps/bot/src/commands/ai.ts`
- Modify: `apps/bot/src/events/messageCreate.ts`, `apps/bot/src/commands/index.ts`, `apps/bot/src/index.ts`
- Test: `apps/bot/tests/ai-chat.service.test.ts`

**Interfaces:**
- Consumes: `FallbackAiProvider`, `walkReplyChain`, `buildGuildContextSnippet`, `splitDiscordMessage`, `aiSettings` from `@nth/db`
- Produces:
  - `shouldRespondToMessage(msg, botUserId, settings): boolean`
  - `handleAiMention(msg, ctx): Promise<void>`
  - `handleGuildMemberWelcome(member, ctx): Promise<void>`

- [ ] **Step 1: Write failing tests for bot/everyone filtering, per-user cooldown, and `allowedMentions: { parse: [], repliedUser: true }`**

```ts
// apps/bot/tests/ai-chat.service.test.ts
import { describe, it, expect, vi } from 'vitest';
import { shouldRespondToMessage, sendSafeAiReply } from '../src/services/ai-chat.service.js';

describe('AI Mention Guard & Safe Reply', () => {
  it('ignores bot authors, @everyone mentions, and channels outside allowlist', () => {
    const settings = { allowedChannelIds: ['ch-ai'] };
    expect(shouldRespondToMessage({ author: { bot: true }, channelId: 'ch-ai', mentions: { has: () => true, everyone: false } } as any, 'bot1', settings)).toBe(false);
    expect(shouldRespondToMessage({ author: { bot: false }, channelId: 'ch-other', mentions: { has: () => true, everyone: false } } as any, 'bot1', settings)).toBe(false);
    expect(shouldRespondToMessage({ author: { bot: false }, channelId: 'ch-ai', mentions: { has: () => false, everyone: true } } as any, 'bot1', settings)).toBe(false);
  });

  it('always disables unsolicited mentions when replying with LLM output', async () => {
    const reply = vi.fn();
    await sendSafeAiReply({ reply } as any, '@everyone chào mừng!');
    expect(reply).toHaveBeenCalledWith({
      content: '@everyone chào mừng!',
      allowedMentions: { parse: [], repliedUser: true },
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- apps/bot/tests/ai-chat.service.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement `ai-chat.service.ts`, `guildMemberAdd.ts`, `/ai config` (`GUILD_MASTER` minTier), and wire into `messageCreate.ts`**

- [ ] **Step 4: Run full verification suite across Phases 1–3**

Run: `npm run typecheck && npm run build && npm test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/bot/src/services/ai-chat.service.ts apps/bot/src/events/guildMemberAdd.ts apps/bot/src/commands/ai.ts apps/bot/src/events/messageCreate.ts apps/bot/src/commands/index.ts apps/bot/src/index.ts apps/bot/tests/ai-chat.service.test.ts
git commit -m "feat(ai): complete Phase 3 with welcome handler, @tag reply, cooldown, and mention safety"
```
