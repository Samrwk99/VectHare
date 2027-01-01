/**
 * Which messages of a chat belong to its memories.
 *
 * SillyTavern marks two different things with `is_system`: messages the user has
 * hidden (/hide, the eye button), and its own notes (help, comments, tool calls,
 * "welcome" and similar). The notes are never memories. Hidden messages are only
 * when "Keep hidden messages in memory" is on.
 */

import { extension_settings } from '../../../../extensions.js';

/** Types that are part of the story although SillyTavern gives them a type. */
const STORY_TYPES = new Set(['narrator', 'assistant_message']);
const SYSTEM_NAME = 'SillyTavern System';

/** A real chat message that the user has hidden (not one of SillyTavern's notes). */
export function isHiddenMessage(message) {
    if (!message?.is_system) return false;
    const extra = message.extra || {};
    if (extra.type && !STORY_TYPES.has(extra.type)) return false;
    if (extra.uses_system_ui || Array.isArray(extra.tool_invocations) || message.name === SYSTEM_NAME) return false;
    // A message that only sets a bias is kept out of the prompt by SillyTavern itself.
    if (extra.bias && !String(message.mes ?? '').replace(/\{\{[\s\S]*?\}\}/g, '').trim()) return false;
    return true;
}

export function keepsHiddenMessages() {
    return extension_settings?.vecthare?.keep_hidden_messages === true;
}

/** Whether a message may be stored in, and stay in, the chat's memories. */
export function isMemoryMessage(message) {
    return !!message && (!message.is_system || (keepsHiddenMessages() && isHiddenMessage(message)));
}
