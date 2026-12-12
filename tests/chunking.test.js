/**
 * Chunking: how messages and documents are split before they are embedded.
 * A chunk that loses or reorders words loses memories; one longer than the
 * size limit may not fit the embedding model; a blank chunk is refused by
 * embedding providers.
 */
import { describe, it, expect } from 'vitest';
import { chunkText, groupConversationTurns, addOverlap } from '../core/chunking.js';

const words = text => text.split(/\s+/).filter(Boolean);

// A document with short and long paragraphs, one very long sentence and one
// word longer than the smallest size below.
const doc = [
    'The lighthouse keeper counted the gulls twice. He wrote the number in a small book.',
    'Short paragraph.',
    Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ') + '.',
    'A sentence. Another one! And a question? ' + 'x'.repeat(130),
    'Final paragraph with a few closing words.',
].join('\n\n');

describe('adaptive chunking', () => {
    it.each([60, 120, 300, 2000])('keeps every word, in order, at chunk size %i', async (size) => {
        const chunks = await chunkText(doc, { strategy: 'adaptive', chunkSize: size });
        expect(chunks.flatMap(c => words(c.text))).toEqual(words(doc));
    });

    it.each([60, 120, 300])('keeps chunks within size %i, except a single word that is longer by itself', async (size) => {
        const chunks = await chunkText(doc, { strategy: 'adaptive', chunkSize: size });
        for (const { text } of chunks) {
            if (text.length > size) expect(words(text)).toHaveLength(1);
        }
    });

    it('keeps paragraphs that fit together, separated as in the text', async () => {
        const chunks = await chunkText('One.\n\nTwo.\n\nThree.', { strategy: 'adaptive', chunkSize: 500 });
        expect(chunks.map(c => c.text)).toEqual(['One.\n\nTwo.\n\nThree.']);
    });

    it('numbers chunks and records the strategy', async () => {
        const chunks = await chunkText(doc, { strategy: 'adaptive', chunkSize: 120 });
        chunks.forEach((c, i) => {
            expect(c.metadata).toMatchObject({ chunkIndex: i, totalChunks: chunks.length, strategy: 'adaptive' });
        });
    });
});

describe('blank input', () => {
    // A blank chunk is refused by embedding providers (VH-032); no chunk at all
    // lets the caller say there is nothing to vectorize.
    it.each(['adaptive', 'paragraph', 'section', 'sentence', 'dialogue'])('makes no chunk from whitespace only (%s)', async (strategy) => {
        await expect(chunkText('   \n\n \t ', { strategy, chunkSize: 200 })).resolves.toEqual([]);
    });

    it('makes no chunk from an empty string or a non-text value', async () => {
        await expect(chunkText('', { strategy: 'adaptive' })).resolves.toEqual([]);
        await expect(chunkText(42, { strategy: 'adaptive' })).resolves.toEqual([]);
    });
});

describe('chat strategies', () => {
    const chat = [
        { mes: 'Hello', is_user: true, name: 'Ann' },
        { mes: 'Hi there', is_user: false, name: 'Sera' },
        { mes: 'How are you?', is_user: true, name: 'Ann' },
        { mes: 'Also, where is the inn?', is_user: true, name: 'Ann' },
        { mes: 'Fine. The inn is north.', is_user: false, name: 'Sera' },
        { mes: 'Anything else?', is_user: false, name: 'Sera' },
    ];

    it('per message: one chunk per message, with its speaker', async () => {
        const chunks = await chunkText(chat, { strategy: 'per_message' });
        expect(chunks.map(c => c.text)).toEqual(chat.map(m => m.mes));
        expect(chunks.map(c => c.metadata.speaker)).toEqual(['Ann', 'Sera', 'Ann', 'Ann', 'Sera', 'Sera']);
    });

    it('conversation turns: a run of messages from one speaker is one turn, and every message is kept once', () => {
        const groups = groupConversationTurns(chat, 'user_character');
        expect(groups.map(g => g.map(m => m.mes))).toEqual([
            ['Hello', 'Hi there'],
            ['How are you?', 'Also, where is the inn?', 'Fine. The inn is north.', 'Anything else?'],
        ]);
    });

    it('conversation turns in character-first order leave an unmatched first user turn on its own', () => {
        const groups = groupConversationTurns(chat, 'character_user');
        expect(groups.map(g => g.map(m => m.mes))).toEqual([
            ['Hello'],
            ['Hi there', 'How are you?', 'Also, where is the inn?'],
            ['Fine. The inn is north.', 'Anything else?'],
        ]);
        expect(groups.flat()).toHaveLength(chat.length);
    });

    it('message batch: groups of the batch size, the last one shorter, nothing dropped', async () => {
        const chunks = await chunkText(chat, { strategy: 'message_batch', batchSize: 4 });
        expect(chunks).toHaveLength(2);
        for (const message of chat) {
            expect(chunks.filter(c => c.text.includes(message.mes))).toHaveLength(1);
        }
    });
});

describe('chunk overlap', () => {
    it.each(['adaptive', 'sentence', 'dialogue'])('changes nothing at 0, the default (%s)', async (strategy) => {
        const plain = await chunkText(doc, { strategy, chunkSize: 120 });
        const zero = await chunkText(doc, { strategy, chunkSize: 120, chunkOverlap: 0 });
        expect(zero).toEqual(plain);
    });

    it('starts each chunk after the first with the end of the one before, from a word start', async () => {
        const plain = (await chunkText(doc, { strategy: 'adaptive', chunkSize: 120 })).map(c => c.text);
        const overlapped = (await chunkText(doc, { strategy: 'adaptive', chunkSize: 120, chunkOverlap: 30 })).map(c => c.text);
        expect(overlapped).toHaveLength(plain.length);
        expect(overlapped[0]).toBe(plain[0]);
        for (let i = 1; i < plain.length; i++) {
            expect(overlapped[i].endsWith(plain[i])).toBe(true);
            const added = overlapped[i].slice(0, overlapped[i].length - plain[i].length).trim();
            if (!added) continue; // the previous chunk's last word alone was longer than the overlap
            expect(added.length).toBeLessThanOrEqual(30);
            // whole words taken from the end of the previous chunk
            expect(plain[i - 1].endsWith(added)).toBe(true);
            expect(words(plain[i - 1]).slice(-words(added).length)).toEqual(words(added));
        }
    });

    it('repeats at most half the chunk size', () => {
        const chunks = ['alpha beta gamma delta epsilon zeta', 'next chunk'];
        const [, second] = addOverlap(chunks, 200, 20);
        expect(second.length - 'next chunk'.length - 1).toBeLessThanOrEqual(10);
        expect(second.endsWith('next chunk')).toBe(true);
    });

    it('takes nothing when the overlap would start inside the only word', () => {
        expect(addOverlap(['Supercalifragilistic', 'second'], 5, 100)).toEqual(['Supercalifragilistic', 'second']);
    });

    it('is not applied to strategies that do not split by size', async () => {
        const chat = [{ mes: 'One message here', is_user: true }, { mes: 'Another message', is_user: false }];
        const plain = await chunkText(chat, { strategy: 'per_message' });
        expect(await chunkText(chat, { strategy: 'per_message', chunkOverlap: 50 })).toEqual(plain);
        const paragraphs = 'First paragraph text.\n\nSecond paragraph text.';
        expect(await chunkText(paragraphs, { strategy: 'paragraph', chunkOverlap: 50 }))
            .toEqual(await chunkText(paragraphs, { strategy: 'paragraph' }));
    });
});
