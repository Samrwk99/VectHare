/**
 * SillyTavern's context line (the orange dashed line in the chat): which chat
 * messages were inside the prompt at the last generation.
 *
 * SillyTavern records it after building each prompt (setInContextMessages):
 * chat_metadata.lastInContextMessageId = chat.length - count, where count is
 * the number of chat messages that fitted, plus one for a swipe, regenerate or
 * continue. VectHare's recall runs BEFORE that, so it uses the line from the
 * previous generation. The number of messages that fitted is carried forward
 * (the line moves on as new messages arrive), shifted by one for a swipe as
 * SillyTavern does.
 *
 * Measured context (VH-138): after each generation the finished prompt is
 * measured: how many tokens everything except the chat messages and VectHare's
 * memories took (system prompt, character, World Info...). The next recall
 * takes the context size SillyTavern gives it NOW (already without the response
 * length), subtracts that and a safety margin, and counts back from the newest
 * message. A changed context size or response length, or a long new message,
 * is therefore used at once instead of one reply later.
 *
 * Used for:
 * - "Skip memories already in context": memories of the open chat that are
 *   still in the prompt are not recalled (replaces Dedup Depth while known);
 * - keeping in-chat injections inside the context (Chat Completion drops a
 *   block placed above the line together with the oldest messages; Text
 *   Completion reserves room for it first and keeps it);
 * - "Place memories at the top of the context";
 * - the readout in the settings panel.
 */
import * as script from '../../../../../script.js';
import { chat_metadata, getCurrentChatId, extension_prompts } from '../../../../../script.js';
import { getContext } from '../../../../extensions.js';
import * as tokenizers from '../../../../tokenizers.js';
import { EXTENSION_PROMPT_TAG } from './constants.js';

const SHIFT_TYPES = new Set(['swipe', 'regenerate', 'continue']);

let generationType = 'normal';
// Set when the generate interceptor runs (never for dry runs); a line is only
// recorded for such a generation. Older SillyTavern versions do not say
// whether GENERATE_AFTER_DATA came from a dry run.
let armed = false;
/** @type {null|{chatId: string, lineIndex: number, promptCount: number, allFit: boolean}} */
let record = null;
// The context size of the generation being built (from the generate interceptor).
let armedBudget = null;
let armedAt = 0;

// VH-138: measurement of the last prompt (also kept in the chat's metadata, so
// it survives a reload), per speaking character: in a group chat each card
// has its own size.
const MEASURE_KEY = 'vecthare_context_measure';
// Chat Completion: tokens each message's role costs beyond its text
// (SillyTavern counts 3 per message, plus a name).
const ROLE_TOKENS = 4;
// When the chat could not be found in the prompt: characters of formatting
// assumed per message beyond its text (name, separators, instruct sequences).
const FALLBACK_FORMAT_CHARS = { chat: 4, text: 40 };
/** Kept out of the measured budget: World Info and other prompts change from reply to reply. */
export function safetyMargin(contextSize) {
    return Math.max(100, Math.round(contextSize * 0.05));
}
/** SillyTavern's MAX_INJECTION_DEPTH. */
export const MAX_DEPTH = 10000;

/** Text Completion (Kobold, Text Gen WebUI, NovelAI, Horde): SillyTavern keeps depth injections. */
export function isTextCompletion() {
    let api;
    try { api = script.main_api; } catch { api = undefined; }
    return typeof api === 'string' && api !== '' && api !== 'openai';
}
function apiKind() {
    return isTextCompletion() ? 'text' : 'chat';
}
function speakerKey() {
    try { return String(getContext()?.name2 ?? ''); } catch { return ''; }
}

/** GENERATION_STARTED (type, params, dryRun) and the generate interceptor. */
export function noteGenerationType(type, dryRun = false) {
    if (dryRun) return;
    generationType = typeof type === 'string' && type ? type : 'normal';
}

/** The generate interceptor: SillyTavern is building a real prompt. */
export function armContextLine(type, contextSize = null) {
    noteGenerationType(type);
    armed = true;
    armedAt = Date.now();
    armedBudget = contextSize > 0 ? Number(contextSize) : null;
}

/**
 * A normal reply has recalled its memories and SillyTavern is still building
 * its prompt (the generate interceptor ran, GENERATE_AFTER_DATA not yet). A
 * background generation may start meanwhile; it must not touch that reply's
 * memories. A minute at most, in case a generation was abandoned.
 */
export function normalGenerationInFlight() {
    return armed && Date.now() - armedAt < 60_000;
}

/** A background (quiet) generation: its prompt is not recorded or measured. */
export function disarmContextLine() {
    armed = false;
    armedBudget = null;
}

/** A chat switch: the recorded line belongs to the previous chat. */
export function forgetContextLine() {
    record = null;
    armed = false;
    armedBudget = null;
}

function liveChat() {
    try {
        const chat = getContext()?.chat;
        return Array.isArray(chat) ? chat : [];
    } catch {
        return [];
    }
}

/** Indices of the messages SillyTavern counts (hidden/system ones are not sent). */
function countedIndices(chat, end = chat.length) {
    const out = [];
    for (let i = 0; i < end; i++) {
        const message = chat[i];
        if (message && (!message.is_system || Array.isArray(message.extra?.tool_invocations))) out.push(i);
    }
    return out;
}

/**
 * GENERATE_AFTER_DATA (data, dryRun): SillyTavern has just set the line for
 * the prompt it built. Records how many messages fitted, and measures the
 * prompt (in the background: the request is not held up).
 * @returns {Promise<void>|undefined} the measurement (for tests)
 */
export function recordContextLine(dryRun = false, data = null) {
    if (dryRun || !armed) return;
    armed = false;
    const budget = armedBudget;
    armedBudget = null;
    const chat = liveChat();
    const line = chat_metadata?.lastInContextMessageId;
    const chatId = getCurrentChatId();
    if (!chatId || !Number.isInteger(line) || line < 0 || line > chat.length) return;
    const shifted = SHIFT_TYPES.has(generationType);
    const counted = countedIndices(chat);
    const countWithShift = chat.length - line;
    const promptCounted = countedIndices(chat, generationType === 'swipe' ? chat.length - 1 : chat.length);
    const promptCount = countWithShift - (shifted ? 1 : 0);
    const allFit = line === 0 || promptCount >= promptCounted.length;
    // Where SillyTavern draws the line: the count-th shown message from the end.
    const lineIndex = allFit ? (counted[0] ?? 0) : counted[Math.max(0, counted.length - countWithShift)];
    record = { chatId, lineIndex, promptCount: allFit ? Infinity : promptCount, allFit };
    const promptText = promptTextOf(data);
    if (!promptText) return;
    const inPrompt = allFit ? promptCounted : promptCounted.slice(Math.max(0, promptCounted.length - promptCount));
    const memoryText = vecthareInjectionText();
    const kind = apiKind();
    const speaker = speakerKey();
    const messageCount = Array.isArray(data?.prompt) ? data.prompt.length : Array.isArray(data?.messages) ? data.messages.length : 0;
    return measurePrompt({ chatId, kind, speaker, budget, promptText, messageCount, inPrompt: inPrompt.map(i => chat[i]), memoryText })
        .catch(error => console.debug('VectHare: prompt measurement skipped:', error?.message || error));
}

/** The finished prompt as text: Text Completion's string, Chat Completion's messages. */
function promptTextOf(data) {
    if (!data || typeof data !== 'object') return '';
    const textOf = content => typeof content === 'string' ? content
        : Array.isArray(content) ? content.map(part => typeof part === 'string' ? part : (part?.text ?? '')).join('\n') : '';
    for (const key of ['prompt', 'messages', 'input']) {
        const value = data[key];
        if (typeof value === 'string' && value) return value;
        if (Array.isArray(value) && value.length) {
            return value.map(message => `${message?.name ? `${message.name}: ` : ''}${textOf(message?.content)}`).join('\n');
        }
    }
    return '';
}

/** VectHare's own injections in this prompt (all positions). */
function vecthareInjectionText() {
    try {
        return Object.entries(extension_prompts)
            .filter(([key, prompt]) => key.startsWith(EXTENSION_PROMPT_TAG) && prompt?.value)
            .map(([, prompt]) => String(prompt.value)).join('\n');
    } catch {
        return '';
    }
}

/** What a chat message costs, in tokens: its text plus the measured formatting. */
function messageCost(message, entry) {
    const chars = String(message?.mes ?? '').length + String(message?.name ?? '').length + entry.formatChars;
    return Math.ceil(chars * entry.ratio) + (entry.kind === 'chat' ? ROLE_TOKENS : 0);
}

/**
 * Characters of formatting per message (name, separators, instruct sequences):
 * the stretch of the prompt from the oldest to the newest message found in it,
 * minus their own text and any memories inside, per message. null when the
 * chat cannot be found (macros or regex changed the text).
 */
function formatCharsFromPrompt(promptText, messages, memoryText) {
    const texts = messages.map(message => String(message?.mes ?? ''));
    const probe = (text, fromEnd) => {
        const value = text.trim();
        if (value.length < 12) return null;
        return fromEnd ? value.slice(-40) : value.slice(0, 40);
    };
    let first = -1;
    let start = -1;
    for (let k = 0; k < Math.min(5, texts.length); k++) {
        const snippet = probe(texts[k], false);
        const at = snippet ? promptText.indexOf(snippet) : -1;
        if (at >= 0) { first = k; start = at; break; }
    }
    let last = -1;
    let end = -1;
    for (let k = texts.length - 1; k >= Math.max(first + 1, texts.length - 5); k--) {
        const snippet = probe(texts[k], true);
        const at = snippet ? promptText.lastIndexOf(snippet) : -1;
        if (at >= 0) { last = k; end = at + snippet.length; break; }
    }
    if (first < 0 || last <= first || end <= start) return null;
    const own = messages.slice(first, last + 1).reduce((sum, message) =>
        sum + String(message?.mes ?? '').length + String(message?.name ?? '').length, 0);
    let span = end - start;
    const memoryAt = memoryText ? promptText.indexOf(memoryText.slice(0, 80)) : -1;
    if (memoryAt > start && memoryAt < end) span -= memoryText.length;
    // the first message's leading formatting lies before `start`: count the gaps
    const perMessage = (span - own) / Math.max(1, last - first);
    return perMessage >= 0 && Number.isFinite(perMessage) ? perMessage : null;
}

async function measurePrompt({ chatId, kind, speaker, budget, promptText, messageCount, inPrompt, memoryText }) {
    const textTokens = await countTokens(promptText);
    if (!(textTokens > 0)) return;
    const ratio = textTokens / promptText.length;
    const measuredFormat = inPrompt.length >= 2 ? formatCharsFromPrompt(promptText, inPrompt, memoryText) : null;
    const entry = { kind, ratio, formatChars: measuredFormat ?? FALLBACK_FORMAT_CHARS[kind], formatMeasured: measuredFormat !== null };
    // Chat Completion: each message's role costs a few tokens beyond its text.
    const promptTokens = textTokens + (kind === 'chat' ? messageCount * ROLE_TOKENS : 0);
    const chatTokens = inPrompt.reduce((sum, message) => sum + messageCost(message, entry), 0);
    const memoryTokens = memoryText ? Math.ceil(memoryText.length * ratio) : 0;
    entry.overhead = Math.max(0, Math.round(promptTokens - chatTokens - memoryTokens));
    entry.budget = budget;
    entry.at = Date.now();
    if (getCurrentChatId() !== chatId) return;
    try {
        const all = chat_metadata[MEASURE_KEY] && typeof chat_metadata[MEASURE_KEY] === 'object' ? chat_metadata[MEASURE_KEY] : {};
        // the size of the memories expected next time: a reply that injected
        // none keeps the last real size (Skip must not count messages the next
        // block will push out as in context)
        entry.memoryTokens = memoryTokens || Number(all[speaker]?.memoryTokens) || 0;
        all[speaker] = entry;
        // the most recent one, for a speaker not measured yet
        all[''] = entry;
        chat_metadata[MEASURE_KEY] = all;
    } catch { /* metadata not writable: measured again next time */ }
}

function readMeasurement() {
    try {
        const all = chat_metadata?.[MEASURE_KEY];
        if (!all || typeof all !== 'object') return null;
        const entry = all[speakerKey()] ?? all[''];
        if (!entry || entry.kind !== apiKind() || !(entry.ratio > 0) || !Number.isFinite(entry.overhead) || !Number.isFinite(entry.formatChars)) return null;
        return entry;
    } catch {
        return null;
    }
}

/**
 * VH-138: the line for this generation from the last prompt's measurement and
 * the context size SillyTavern gives now. null when nothing was measured yet.
 * fitWith(tokens): how many of the newest messages fit with a block of that
 * size; a block at that depth sits at the top of the context.
 */
export function measuredContextLine(type, contextSize) {
    if (!(contextSize > 0) || !getCurrentChatId()) return null;
    const entry = readMeasurement();
    if (!entry) return null;
    const chat = liveChat();
    const end = type === 'swipe' && chat.length ? chat.length - 1 : chat.length;
    const promptMessages = countedIndices(chat, end);
    const chatBudget = contextSize - entry.overhead - safetyMargin(contextSize);
    // newest first: cumulative[k] = tokens of the k newest messages
    const cumulative = [0];
    for (let i = promptMessages.length - 1; i >= 0; i--) {
        cumulative.push(cumulative[cumulative.length - 1] + messageCost(chat[promptMessages[i]], entry));
        if (cumulative[cumulative.length - 1] > chatBudget) break;
    }
    const fitWith = (tokens = 0) => {
        let count = 0;
        while (count + 1 < cumulative.length && cumulative[count + 1] + tokens <= chatBudget) count++;
        return count;
    };
    // the memories of this recall are not known yet: as much as last time
    const expectedMemoryTokens = entry.memoryTokens || 0;
    const count = fitWith(expectedMemoryTokens);
    const inContext = promptMessages.slice(promptMessages.length - count);
    return {
        known: true,
        limitReached: count < promptMessages.length,
        inContext,
        promptMessages,
        line: inContext[0] ?? null,
        source: 'measured',
        fitWith,
        memoryTokensPerChar: entry.ratio,
    };
}

/**
 * The line for the generation now being built.
 * @param {string} [type] generation type
 * @returns {{known: boolean, limitReached: boolean, inContext: number[], promptMessages: number[], line: number|null, source: string}}
 *   inContext: indices (in the live chat) of the messages expected in this prompt.
 */
export function readContextLine(type = 'normal') {
    const chat = liveChat();
    const end = type === 'swipe' && chat.length ? chat.length - 1 : chat.length;
    const promptMessages = countedIndices(chat, end);
    const unknown = { known: false, limitReached: false, inContext: [], promptMessages, line: null, source: 'unknown' };
    const chatId = getCurrentChatId();
    if (!chatId) return unknown;
    const all = source => ({ known: true, limitReached: false, inContext: promptMessages, promptMessages,
        line: promptMessages[0] ?? null, source });

    if (record && record.chatId === chatId) {
        if (record.allFit || record.promptCount >= promptMessages.length) return all('generation');
        const inContext = promptMessages.slice(promptMessages.length - record.promptCount);
        return { known: true, limitReached: true, inContext, promptMessages, line: inContext[0], source: 'generation' };
    }
    // After a reload: SillyTavern's saved line (no count to carry forward).
    const saved = chat_metadata?.lastInContextMessageId;
    if (Number.isInteger(saved) && saved >= 0 && saved < chat.length) {
        if (saved === 0) return all('saved');
        const inContext = promptMessages.filter(index => index >= saved);
        if (inContext.length >= promptMessages.length) return all('saved');
        return { known: true, limitReached: true, inContext, promptMessages, line: inContext[0] ?? null, source: 'saved' };
    }
    return unknown;
}

/**
 * The line for the generation being built: measured from the last prompt
 * (VH-138) when there is a measurement for this chat and API; otherwise
 * SillyTavern's line from the last generation (or the one saved with the
 * chat); otherwise an estimate.
 * Before SillyTavern has drawn a line in this chat (its first generation, or a
 * chat from before SillyTavern recorded one): the newest messages that fit in
 * 60% of the context size SillyTavern gives the generate interceptor. The rest
 * of the prompt (system prompt, character, World Info) is not known here, so
 * the estimate leans small: a memory slightly inside is recalled, rather than a
 * block placed where SillyTavern would cut it.
 * @param {string} type
 * @param {number} contextSize tokens
 */
export function estimateContextLine(type, contextSize) {
    const measured = measuredContextLine(type, contextSize);
    if (measured) return measured;
    const state = readContextLine(type);
    if (state.known || !(contextSize > 0)) return state;
    const chat = liveChat();
    const budget = Math.floor(contextSize * 0.6);
    const promptMessages = state.promptMessages;
    let used = 0;
    let first = promptMessages.length;
    for (let i = promptMessages.length - 1; i >= 0; i--) {
        const message = chat[promptMessages[i]];
        // A character-based estimate: running SillyTavern's tokenizer over a
        // long chat (some tokenizers are remote) could take the whole time limit.
        const tokens = Math.ceil(`${message?.name ?? ''}: ${message?.mes ?? ''}`.length / 3.5);
        if (used + tokens > budget) break;
        used += tokens;
        first = i;
    }
    const inContext = promptMessages.slice(first);
    return {
        known: true,
        limitReached: first > 0,
        inContext,
        promptMessages,
        line: inContext[0] ?? null,
        source: 'estimate',
    };
}

/**
 * The settings panel readout: where SillyTavern's line is now.
 * @returns {{state: 'no-chat'|'unknown'|'all'|'line', text: string, from?: number, to?: number, count?: number}}
 */
export function describeContextLine() {
    const chatId = getCurrentChatId();
    if (!chatId) return { state: 'no-chat', text: 'No chat open' };
    const chat = liveChat();
    const counted = countedIndices(chat);
    const last = chat.length - 1;
    let from = null;
    if (record && record.chatId === chatId) {
        if (record.allFit) from = 0;
        else from = Math.min(record.lineIndex, Math.max(0, last));
    } else {
        const saved = chat_metadata?.lastInContextMessageId;
        if (Number.isInteger(saved) && saved >= 0 && saved < Math.max(1, chat.length)) from = saved;
    }
    if (from === null) return { state: 'unknown', text: 'Not known yet — generate once in this chat' };
    const inside = counted.filter(index => index >= from);
    if (from === 0 || inside.length >= counted.length) {
        return { state: 'all', text: `Context limit not reached yet — all ${counted.length} messages are in context`, count: counted.length };
    }
    return { state: 'line', text: `In context: messages #${from}–#${last} (${inside.length})`, from, to: last, count: inside.length };
}

/** Token count with SillyTavern's tokenizer for the current API. */
export async function countTokens(text) {
    const value = String(text ?? '');
    try {
        if (typeof tokenizers.getTokenCountAsync === 'function') return await tokenizers.getTokenCountAsync(value);
        if (typeof tokenizers.getTokenCount === 'function') return tokenizers.getTokenCount(value);
    } catch (error) {
        console.debug('VectHare: token count failed, estimating:', error?.message || error);
    }
    return Math.ceil(value.length / 3.5);
}

/**
 * How many of the oldest in-context messages a block of `tokens` pushes out of
 * the context (plus one for safety): the block must sit below them to stay in.
 * @param {number[]} inContext live-chat indices, oldest first
 * @param {number} tokens
 */
export async function messagesDisplacedBy(inContext, tokens) {
    if (!(tokens > 0)) return 0;
    const chat = liveChat();
    let sum = 0;
    let k = 0;
    while (k < inContext.length && sum < tokens) {
        const message = chat[inContext[k]];
        sum += await countTokens(`${message?.name ?? ''}: ${message?.mes ?? ''}`);
        k++;
    }
    return k + 1;
}

/** For tests. */
export function _contextLineRecord() {
    return record;
}
