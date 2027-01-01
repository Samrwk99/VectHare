/**
 * Which messages belong to a chat's memories. SillyTavern uses one flag for
 * messages the user hid and for its own notes; mixing them up would either store
 * help texts as memories or lose the hidden messages the user wants kept.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const settings = vi.hoisted(() => ({ vecthare: {} }));
vi.mock('../../../../extensions.js', () => ({ extension_settings: settings, getContext: () => ({ chat: [] }) }));

import { isMemoryMessage } from '../core/chat-messages.js';

const hidden = { name: 'Sera', is_system: true, mes: 'The bell rings.', extra: { api: 'x' } };
const notes = {
    comment: { name: 'Note', is_system: true, mes: 'remember this', extra: { type: 'comment' } },
    help: { name: 'SillyTavern System', is_system: true, mes: 'Hello there!', extra: { type: 'help' } },
    toolCall: { name: 'SillyTavern System', is_system: true, mes: '', extra: { tool_invocations: [{}] } },
    biasOnly: { name: 'Sera', is_system: true, mes: '{{"calm"}}', extra: { bias: 'calm' } },
};

describe('messages that belong to the memories', () => {
    beforeEach(() => { settings.vecthare = {}; });

    it('hidden messages only while the option is on', () => {
        expect(isMemoryMessage(hidden)).toBe(false);
        settings.vecthare.keep_hidden_messages = true;
        expect(isMemoryMessage(hidden)).toBe(true);
        expect(isMemoryMessage({ ...hidden, extra: { type: 'narrator' } })).toBe(true); // a hidden /sys message
        expect(isMemoryMessage({ ...hidden, extra: undefined })).toBe(true); // old chats
    });

    it.each(Object.entries(notes))('SillyTavern\'s own notes never (%s)', (_, note) => {
        settings.vecthare.keep_hidden_messages = true;
        expect(isMemoryMessage(note)).toBe(false);
    });
});
