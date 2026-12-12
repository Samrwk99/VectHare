/**
 * The context line (VH-138): which chat messages the next prompt will hold,
 * worked out from the last prompt's measurement and the context size
 * SillyTavern gives now. It decides which memories count as "already in
 * context" and where a block at the top of the context goes; a change of
 * context size or response length mid-chat must move it.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const state = vi.hoisted(() => ({ chat: [], api: 'openai' }));
vi.mock('../../../../extensions.js', () => ({
    extension_settings: {},
    getContext: () => ({ chat: state.chat, name2: 'Sera' }),
}));
vi.mock('../../../../../script.js', async (importOriginal) => ({
    ...(await importOriginal()),
    get main_api() { return state.api; },
}));

import { chat_metadata } from '../../../../../script.js';
import { measuredContextLine, safetyMargin } from '../core/context-line.js';

// 40 messages of 396 characters, no name: (396 + 4 formatting) x 0.25 = 100
// tokens of text + 4 for the role = 104 tokens each in Chat Completion.
const PER_MESSAGE = 104;
const OVERHEAD = 500;
const measure = (extra = {}) => {
    chat_metadata.vecthare_context_measure = {
        '': { kind: 'chat', ratio: 0.25, formatChars: 4, formatMeasured: true, overhead: OVERHEAD, memoryTokens: 0, ...extra },
    };
};
const fitting = contextSize => Math.floor((contextSize - OVERHEAD - safetyMargin(contextSize)) / PER_MESSAGE);

describe('measured context line', () => {
    beforeEach(() => {
        state.api = 'openai';
        state.chat = Array.from({ length: 40 }, (_, i) => ({ mes: 'x'.repeat(396), is_user: i % 2 === 0 }));
        measure();
    });

    it('holds the newest messages that fit the context size, less the prompt around them and a safety margin', () => {
        const line = measuredContextLine('normal', 4096);
        expect(fitting(4096)).toBe(32);
        expect(line.inContext).toEqual(Array.from({ length: 32 }, (_, i) => 8 + i));
        expect(line.line).toBe(8);
        expect(line.limitReached).toBe(true);
    });

    it('follows a smaller or larger context size at once (context or response length changed mid-chat)', () => {
        expect(measuredContextLine('normal', 2048).inContext).toHaveLength(fitting(2048));
        expect(measuredContextLine('normal', 8192).inContext).toHaveLength(Math.min(40, fitting(8192)));
        expect(fitting(2048)).toBeLessThan(fitting(4096));
    });

    it('leaves room for the memories expected (as large as the last block), so messages they push out do not count as in context', () => {
        const without = measuredContextLine('normal', 4096).inContext.length;
        measure({ memoryTokens: 300 });
        const withMemories = measuredContextLine('normal', 4096);
        expect(withMemories.inContext).toHaveLength(Math.floor((4096 - OVERHEAD - safetyMargin(4096) - 300) / PER_MESSAGE));
        expect(withMemories.inContext.length).toBeLessThan(without);
    });

    it('tells how many messages fit beside a block of a given size (placement at the top of the context)', () => {
        const line = measuredContextLine('normal', 4096);
        expect(line.fitWith(0)).toBe(32);
        expect(line.fitWith(PER_MESSAGE * 3)).toBe(29);
        expect(line.fitWith(1e9)).toBe(0);
    });

    it('holds every message, with the limit not reached, when the whole chat fits', () => {
        const line = measuredContextLine('normal', 100000);
        expect(line.inContext).toHaveLength(40);
        expect(line.limitReached).toBe(false);
    });

    it('leaves out the reply being swiped, and hidden messages SillyTavern does not send', () => {
        state.chat[10].is_system = true;
        const line = measuredContextLine('swipe', 100000);
        expect(line.promptMessages).not.toContain(39);
        expect(line.promptMessages).not.toContain(10);
        expect(line.promptMessages).toHaveLength(38);
    });

    it('ignores a measurement from the other kind of API (Text vs Chat Completion), and works without one', () => {
        state.api = 'kobold';
        expect(measuredContextLine('normal', 4096)).toBeNull();
        state.api = 'openai';
        delete chat_metadata.vecthare_context_measure;
        expect(measuredContextLine('normal', 4096)).toBeNull();
        expect(measuredContextLine('normal', 0)).toBeNull();
    });
});
