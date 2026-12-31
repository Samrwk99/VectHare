/**
 * Tests for collection metadata activation policies.
 */

import { describe, it, expect, beforeEach } from 'vitest';

// The code reads SillyTavern's extension settings through the alias in
// vitest.config.js (tests/stubs/extensions.js). Using that same object here is
// what makes the reset in beforeEach reach the code (a vi.mock of another path
// did not, so every test saw the collections of the tests before it).
import { extension_settings } from './stubs/extensions.js';
import {
    setCollectionMeta,
    setCollectionLock,
    setCollectionCharacterLock,
    shouldCollectionActivate,
    addCollectionToChatPolicy,
    setChatCollectionPolicy,
    getChatCollectionPolicy,
    applyChatCollectionPolicy,
    filterActiveCollections,
    effectiveChunkOverlap,
    getCollectionMeta,
    getCollectionDecaySettings,
    getCollectionLocks,
    getCollectionCharacterLocks,
    keepDecayOfExistingCollections,
    lastCollectionActivity,
    noteChunksChanged,
    noteCollectionsUsed,
} from '../core/collection-metadata.js';
import { applyNewCollectionSettings } from '../core/collection-defaults.js';
import { parseRegistryKey } from '../core/collection-ids.js';

describe('collection metadata activation policies', () => {
    beforeEach(() => {
        extension_settings.vecthare = { collections: {}, chatCollectionPolicies: {} };
    });

    it('should block exclusive chat-locked collections outside their locked chat', async () => {
        setCollectionMeta('lorebook_alpha', {
            enabled: true,
            alwaysActive: true,
            lockMode: 'exclusive',
        });
        setCollectionLock('lorebook_alpha', 'chat-2');

        await expect(shouldCollectionActivate('lorebook_alpha', {
            currentChatId: 'chat-1',
            collectionDecisions: [],
        })).resolves.toBe(false);

        await expect(shouldCollectionActivate('lorebook_alpha', {
            currentChatId: 'chat-2',
            collectionDecisions: [],
        })).resolves.toBe(true);
    });

    it('should force collections selected for the current chat without triggers', async () => {
        setCollectionMeta('lorebook_forced', {
            enabled: true,
            triggers: [],
            conditions: { enabled: false, rules: [] },
        });
        addCollectionToChatPolicy('chat-2', 'lorebook_forced');

        await expect(shouldCollectionActivate('lorebook_forced', {
            currentChatId: 'chat-2',
            collectionDecisions: [],
        })).resolves.toBe(true);
    });

    it('should keep disabled collections blocked even when selected for the chat', async () => {
        setCollectionMeta('lorebook_disabled_forced', { enabled: false });
        addCollectionToChatPolicy('chat-2', 'lorebook_disabled_forced');

        await expect(shouldCollectionActivate('lorebook_disabled_forced', {
            currentChatId: 'chat-2',
            collectionDecisions: [],
        })).resolves.toBe(false);
    });

    it('should apply only-selected chat policy to lorebook collections without removing non-lorebooks', () => {
        setChatCollectionPolicy('chat-2', {
            mode: 'only_selected',
            selectedCollections: ['lorebook_keep'],
        });

        const result = applyChatCollectionPolicy(
            ['lorebook_keep', 'lorebook_drop', 'vecthare_chat_current'],
            'chat-2',
            { lorebooksOnly: true }
        );

        expect(result).toEqual(['lorebook_keep', 'vecthare_chat_current']);
        expect(getChatCollectionPolicy('chat-2').mode).toBe('only_selected');
    });

    it('should suppress peer lorebooks when an exclusive lorebook is active', async () => {
        setCollectionMeta('lorebook_exclusive', {
            enabled: true,
            alwaysActive: true,
            exclusiveWhenActive: true,
            exclusiveScope: 'lorebook',
        });
        setCollectionMeta('lorebook_other', {
            enabled: true,
            alwaysActive: true,
        });
        setCollectionMeta('document_other', {
            enabled: true,
            alwaysActive: true,
        });

        const active = await filterActiveCollections(
            ['lorebook_exclusive', 'lorebook_other', 'document_other'],
            { currentChatId: 'chat-2', collectionDecisions: [] }
        );

        expect(active).toEqual(['lorebook_exclusive', 'document_other']);
    });

    // The default lock behaviour ("Prefer locked chats/characters") adds chats
    // where the collection is always used; it does not keep it out of others.
    it('should not restrict a prefer-locked collection to its locked chat', async () => {
        setCollectionMeta('lorebook_prefer', { enabled: true, alwaysActive: true });
        setCollectionLock('lorebook_prefer', 'chat-2');
        await expect(shouldCollectionActivate('lorebook_prefer', { currentChatId: 'chat-1', collectionDecisions: [] })).resolves.toBe(true);
    });

    it('should activate a prefer-locked collection without triggers only in its locked chat', async () => {
        setCollectionMeta('lorebook_locked_only', { enabled: true, triggers: [], conditions: { enabled: false, rules: [] } });
        setCollectionLock('lorebook_locked_only', 'chat-2');
        await expect(shouldCollectionActivate('lorebook_locked_only', { currentChatId: 'chat-2', collectionDecisions: [] })).resolves.toBe(true);
        await expect(shouldCollectionActivate('lorebook_locked_only', { currentChatId: 'chat-1', collectionDecisions: [] })).resolves.toBe(false);
    });

    it('should let an exclusive character lock activate in any chat with that character, and no other', async () => {
        setCollectionMeta('lorebook_char', { enabled: true, alwaysActive: true, lockMode: 'exclusive' });
        setCollectionCharacterLock('lorebook_char', 'seraphina.png');
        await expect(shouldCollectionActivate('lorebook_char', { currentChatId: 'chat-9', currentCharacterId: 'seraphina.png', collectionDecisions: [] })).resolves.toBe(true);
        await expect(shouldCollectionActivate('lorebook_char', { currentChatId: 'chat-9', currentCharacterId: 'kael.png', collectionDecisions: [] })).resolves.toBe(false);
    });

    // Another chat's own memories never leak in by default, not even when Always
    // Active; locking that collection to this chat brings them in on purpose.
    it("should skip another chat's own collection unless it is locked or forced for this chat", async () => {
        extension_settings.vecthare.chatCollectionBindings = {
            version: 1,
            byCollection: { vecthare_chat_other: { status: 'active', owner: 'default-user', chat: 'Other chat', bindingKind: 'vecthare-settings' } },
        };
        setCollectionMeta('vecthare_chat_other', { enabled: true, alwaysActive: true });
        const decisions = [];
        await expect(shouldCollectionActivate('vecthare_chat_other', { currentChatId: 'chat-1', collectionDecisions: decisions })).resolves.toBe(false);
        expect(decisions[0].reason).toMatch(/another chat/i);

        setCollectionLock('vecthare_chat_other', 'chat-1');
        await expect(shouldCollectionActivate('vecthare_chat_other', { currentChatId: 'chat-1', collectionDecisions: [] })).resolves.toBe(true);
        await expect(shouldCollectionActivate('vecthare_chat_other', { currentChatId: 'chat-3', collectionDecisions: [] })).resolves.toBe(false);
    });

    it('should not activate a collection with no triggers, conditions, lock or Always Active', async () => {
        setCollectionMeta('document_plain', { enabled: true, triggers: [], conditions: { enabled: false, rules: [] } });
        await expect(shouldCollectionActivate('document_plain', { currentChatId: 'chat-1', collectionDecisions: [] })).resolves.toBe(false);
    });
});

// Chunk Overlap was recorded (50 by default) long before it was applied; a
// collection recorded then has chunks without overlap and must be chunked
// again without it.
describe('effective chunk overlap of a recorded collection', () => {
    it('is none for a collection recorded before overlap was applied, whatever it recorded', () => {
        expect(effectiveChunkOverlap({ strategy: 'adaptive', chunkOverlap: 50 })).toBe(0);
        expect(effectiveChunkOverlap({ strategy: 'adaptive' })).toBe(0);
        expect(effectiveChunkOverlap(null)).toBe(0);
    });

    it('is the recorded value for a collection made since', () => {
        expect(effectiveChunkOverlap({ chunkOverlap: 80, overlapApplied: true })).toBe(80);
        expect(effectiveChunkOverlap({ chunkOverlap: 0, overlapApplied: true })).toBe(0);
        expect(effectiveChunkOverlap({ chunkOverlap: 'junk', overlapApplied: true })).toBe(0);
    });
});

describe('Default Collection Settings (VH-153)', () => {
    const origin = { owner: { type: 'character', id: 'Seraphina.png' }, chat: 'Chat one' };
    const group = { owner: { type: 'group', id: '17' }, chat: 'Group chat' };
    beforeEach(() => {
        extension_settings.vecthare = { collections: {}, chatCollectionPolicies: {}, registry: [],
            new_collection_settings: { lockToChat: true, lockToCharacter: true, xmlTag: 'mem', triggerScanDepth: 9 } };
    });

    it('gives a new collection the choices, with locks from the chat it was created from', () => {
        applyNewCollectionSettings('lorebook_new', origin);
        expect(getCollectionLocks('lorebook_new')).toEqual(['Chat one']);
        expect(getCollectionCharacterLocks('lorebook_new')).toEqual(['Seraphina.png']);
        expect(getCollectionMeta('lorebook_new')).toMatchObject({ xmlTag: 'mem', triggerScanDepth: 9, lockMode: 'prefer' });
    });

    it('locks nothing without a chat, and no character in a group chat', () => {
        applyNewCollectionSettings('lorebook_nowhere', null);
        expect([...getCollectionLocks('lorebook_nowhere'), ...getCollectionCharacterLocks('lorebook_nowhere')]).toEqual([]);
        applyNewCollectionSettings('lorebook_group', group);
        expect(getCollectionLocks('lorebook_group')).toEqual(['Group chat']);
        expect(getCollectionCharacterLocks('lorebook_group')).toEqual([]);
    });

    it('happens once, keeps what was set before, and leaves rebuilds alone', () => {
        setCollectionMeta('lorebook_kept', { xmlTag: 'mine', lockedToChatIds: ['Other chat'] });
        expect(applyNewCollectionSettings('lorebook_kept', origin)).toBe(true);
        expect(getCollectionMeta('lorebook_kept').xmlTag).toBe('mine');
        expect(getCollectionLocks('lorebook_kept')).toEqual(['Other chat']);
        setCollectionMeta('lorebook_kept', { triggerScanDepth: 5 });
        expect(applyNewCollectionSettings('lorebook_kept', origin)).toBe(false);
        expect(getCollectionMeta('lorebook_kept').triggerScanDepth).toBe(5);
        setCollectionMeta('vecthare_chat_staged', { rebuildFrom: 'vecthare_chat_old' });
        expect(applyNewCollectionSettings('vecthare_chat_staged', origin)).toBe(false);
    });

    it('is used in its chat also when that chat takes only selected lorebooks', async () => {
        setChatCollectionPolicy('Chat one', { mode: 'only_selected' }, origin.owner);
        applyNewCollectionSettings('lorebook_selected', origin);
        expect(getChatCollectionPolicy('Chat one', origin.owner).selectedCollections).toEqual(['lorebook_selected']);
    });

    it('changing the default temporal weighting leaves existing collections as they are', () => {
        setCollectionMeta('lorebook_old', { type: 'lorebook' }); // follows the default until now
        const before = getCollectionDecaySettings('lorebook_old');
        keepDecayOfExistingCollections();
        extension_settings.vecthare.default_decay_enabled = true;
        extension_settings.vecthare.new_collection_settings.temporalDecay = { halfLife: 7 };
        expect(getCollectionDecaySettings('lorebook_old')).toEqual(before);
        expect(getCollectionDecaySettings('lorebook_unseen')).toMatchObject({ enabled: true, halfLife: 7 });
    });
});

describe('order of the Database Browser (VH-152)', () => {
    beforeEach(() => { extension_settings.vecthare = { collections: {}, chatCollectionPolicies: {} }; });

    it('goes by what happened last: created, changed or used', async () => {
        const collections = extension_settings.vecthare.collections;
        collections.lorebook_a = { createdAt: '2026-12-01T00:00:00Z' };
        collections.lorebook_b = { createdAt: '2026-11-01T00:00:00Z', lastUsed: Date.parse('2026-12-20T00:00:00Z') };
        collections.lorebook_c = { recordCreatedAt: Date.parse('2026-10-01T00:00:00Z') };
        const order = () => ['lorebook_a', 'lorebook_b', 'lorebook_c', 'lorebook_unknown']
            .sort((x, y) => lastCollectionActivity(y) - lastCollectionActivity(x));
        expect(order()).toEqual(['lorebook_b', 'lorebook_a', 'lorebook_c', 'lorebook_unknown']);
        noteChunksChanged('lorebook_c');
        await new Promise(resolve => setTimeout(resolve, 5));
        expect(order()[0]).toBe('lorebook_c');
        noteCollectionsUsed(['standard:ollama:lorebook_a']);
        expect(order()[0]).toBe('lorebook_a');
        noteChunksChanged('lorebook_removed'); // does not bring back a record
        expect(collections.lorebook_removed).toBeUndefined();
    });

    it('knows a store that does not say its provider by its id', () => {
        expect(parseRegistryKey('qdrant:unknown:vecthare_chat_x')).toEqual({ backend: 'qdrant', source: null, collectionId: 'vecthare_chat_x' });
    });
});
