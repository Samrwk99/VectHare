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
} from '../core/collection-metadata.js';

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
