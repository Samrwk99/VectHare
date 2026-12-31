/**
 * Defaults for new collections (settings panel: "New Collection Defaults"):
 * how text is stored (Default Vectorizing Settings) and when and how the
 * collection is used (Default Collection Settings, at the end of this file).
 * The Vectorize dialog starts from these and can change them for one
 * vectorization; Sync Chat uses them for a chat vectorized for the first time.
 * Existing collections always keep their own saved settings.
 */
import { extension_settings, getContext } from '../../../../extensions.js';
import {
    getDefaultDecayForType, getStoredCollectionRecord, setCollectionMeta, setCollectionLock, setCollectionCharacterLock,
    addCollectionToChatPolicy, getChatCollectionPolicy, setChatCollectionPolicy,
} from './collection-metadata.js';
import { getBoundChatDetails, getChatOwner, normChat } from './collection-ids.js';
import { getCurrentChatId } from '../../../../../script.js';
import { getCleaningSettings, getPatternsForPreset } from './text-cleaning.js';
import { LIVE_CHAT_STRATEGIES } from './content-types.js';

export const KEYWORD_LEVELS = ['off', 'minimal', 'balanced', 'aggressive'];

export function clampBatchSize(value) {
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) ? Math.min(20, Math.max(2, n)) : 4;
}

export function clampKeywordWeight(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.min(3, Math.max(0.01, n)) : 1.5;
}

/** The default text cleaning preset (the Text Cleaning manager's selection). */
export function getDefaultCleaningPreset() {
    return getCleaningSettings().selectedPreset || 'custom';
}

/**
 * Cleaning patterns for one vectorization. The default preset gives exactly
 * what the Text Cleaning manager applies.
 */
export function getCleaningPatternsFor(presetId) {
    return getPatternsForPreset(presetId || getDefaultCleaningPreset());
}

/**
 * @param {string} contentType 'chat', 'lorebook', 'document', ...
 * @returns {{keywordLevel: string, keywordBaseWeight: number, cleaningPreset: string, temporalDecay: object,
 *   strategy?: string, conversation_turn_order?: string, batchSize?: number}}
 */
export function getNewCollectionDefaults(contentType) {
    const settings = extension_settings.vecthare || {};
    const defaults = {
        keywordLevel: KEYWORD_LEVELS.includes(settings.keyword_extraction_level) ? settings.keyword_extraction_level : 'balanced',
        keywordBaseWeight: clampKeywordWeight(settings.keyword_base_weight),
        cleaningPreset: getDefaultCleaningPreset(),
        temporalDecay: getDefaultDecayForType(contentType),
    };
    if (contentType === 'chat') {
        defaults.strategy = LIVE_CHAT_STRATEGIES.includes(settings.chunking_strategy) ? settings.chunking_strategy : 'per_message';
        defaults.conversation_turn_order = settings.conversation_turn_order === 'character_user' ? 'character_user' : 'user_character';
        defaults.batchSize = clampBatchSize(settings.batch_size);
    }
    return defaults;
}

// ---------------------------------------------------------------------------
// VH-153: Default Collection Settings - what a new collection's own Collection
// Settings start with. Written once, when the collection is made.
// ---------------------------------------------------------------------------

/** The record fields and their values without any choice (as in collection-metadata.js). */
const PLAIN_COLLECTION_SETTINGS = {
    alwaysActive: false, lockMode: 'prefer', exclusiveWhenActive: false, exclusiveScope: 'lorebook',
    triggers: [], triggerMatchMode: 'any', triggerCaseSensitive: false, triggerScanDepth: 5,
    conditions: { enabled: false, logic: 'AND', rules: [] },
    context: '', xmlTag: '', position: null, depth: null,
};

/** The choices of the Default Collection Settings window, complete. */
export function getNewCollectionSettings() {
    return structuredClone({
        ...PLAIN_COLLECTION_SETTINGS,
        lockToChat: false,
        lockToCharacter: false,
        chatPolicy: 'normal',
        ...(extension_settings.vecthare?.new_collection_settings || {}),
        temporalDecay: getDefaultDecayForType('chat'),
    });
}

/** The open chat, for a collection that is about to be made from it: { owner, chat }, or null. */
export function currentOriginChat() {
    const owner = getChatOwner(getContext());
    const chat = normChat(getCurrentChatId());
    return owner && chat ? { owner, chat } : null;
}

/**
 * Gives a collection that was just created the Default Collection Settings.
 * Happens once per collection, and never replaces something already set on it.
 * (Temporal weighting is written by the vectorizers, which let the Vectorize
 * window choose it per run.)
 * @param {string} collectionId
 * @param {{owner: {type: string, id: string}, chat: string}|null} [origin] The chat it was created
 *   from, as it was when the run started. A chat's own collection knows its chat.
 * @returns {boolean} whether they were applied now
 */
export function applyNewCollectionSettings(collectionId, origin = null) {
    const record = getStoredCollectionRecord(collectionId)?.record || {};
    // A rebuild takes over the settings of the collection it replaces.
    if (record.newCollectionSettingsApplied || record.rebuildFrom) return false;
    const chosen = getNewCollectionSettings();
    const update = { newCollectionSettingsApplied: true };
    for (const [field, plain] of Object.entries(PLAIN_COLLECTION_SETTINGS)) {
        const untouched = record[field] === undefined || JSON.stringify(record[field]) === JSON.stringify(plain);
        if (untouched) update[field] = chosen[field];
    }
    setCollectionMeta(collectionId, update);

    const own = getBoundChatDetails(collectionId);
    const { owner, chat } = own || origin || {};
    if (!owner || !chat) return true; // made with no chat open: nothing to lock to
    // The policy is the chat's: set with the chat's own collection only, and not over a choice made there.
    if (own && chosen.chatPolicy !== 'normal' && getChatCollectionPolicy(chat, owner).mode === 'normal') {
        setChatCollectionPolicy(chat, { mode: chosen.chatPolicy }, owner);
    }
    if (record.lockedToChatIds?.length || record.lockedToCharacterIds?.length || record.lockedToChatId) return true;
    if (chosen.lockToChat) {
        setCollectionLock(collectionId, chat);
        // A chat that goes by its selected collections would pass over one that is only locked to it.
        if (getChatCollectionPolicy(chat, owner).mode !== 'normal') addCollectionToChatPolicy(chat, collectionId, owner);
    }
    // (A group chat has no single character.)
    if (chosen.lockToCharacter && owner.type === 'character') setCollectionCharacterLock(collectionId, owner.id);
    return true;
}
