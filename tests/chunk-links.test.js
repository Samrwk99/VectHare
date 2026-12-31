/**
 * VH-157: chunk links and inclusive groups, as the recall runs them.
 */
import { describe, it, expect } from 'vitest';
import { processChunkLinks, pickWithHardLinks, buildSearchContext, evaluateConditionRule, normalizeConditionRule } from '../core/conditional-activation.js';
import { processChunkGroups, mergeVirtualLinks, createGroup } from '../core/chunk-groups.js';

const found = [{ hash: 11, score: 0.9 }, { hash: 12, score: 0.8 }, { hash: 13, score: 0.7 }, { hash: 14, score: 0.6 }];
const run = group => {
    const result = processChunkGroups(found, [group], new Map(found.map(c => [String(c.hash), c])), {});
    const meta = mergeVirtualLinks(new Map(found.map(c => [String(c.hash), {}])), result.virtualLinks);
    return processChunkLinks(result.chunks, meta).chunks;
};

describe('inclusive groups', () => {
    it('soft: members of a group lift each other, by the boost set on the group', () => {
        const chunks = run({ ...createGroup('g', 'inclusive'), linkType: 'soft', boost: 0.25, members: ['12', '14'] });
        expect(chunks.map(c => c.hash)).toEqual([12, 11, 14, 13]);
        expect(chunks.find(c => c.hash === 14).score).toBeCloseTo(0.85);
        const off = run({ ...createGroup('g', 'inclusive'), linkType: 'soft', boost: 0, members: ['12', '14'] });
        expect(off.map(c => c.score)).toEqual([0.9, 0.8, 0.7, 0.6]);
    });

    it('hard: a chosen member brings the others along, a member that is not chosen does not', () => {
        const chunks = run({ ...createGroup('g', 'inclusive'), linkType: 'hard', members: ['11', '14'] });
        expect([...pickWithHardLinks(chunks, 2)].map(c => c.hash)).toEqual([11, 12, 14]);
        const weak = run({ ...createGroup('g', 'inclusive'), linkType: 'hard', members: ['13', '14'] });
        expect([...pickWithHardLinks(weak, 2)].map(c => c.hash)).toEqual([11, 12]);
    });
});

describe('links set on a chunk', () => {
    it('are read as the Chunk Visualizer stores them', () => {
        const meta = new Map([['11', { chunkLinks: [{ targetHash: '14', mode: 'force' }, { targetHash: '13', mode: 'soft' }] }]]);
        const { chunks } = processChunkLinks(found, meta, 0.15);
        expect([...pickWithHardLinks(chunks, 1)].map(c => c.hash)).toEqual([11, 14]);
        expect(chunks.find(c => c.hash === 13).score).toBeCloseTo(0.85);
    });

    it('work with the metadata map of the recall, whatever type the hashes have', () => {
        const meta = new Map([['11', { links: [{ target: '13', type: 'soft' }, { target: '99', type: 'hard' }] }]]);
        const { chunks, missingHardLinks } = processChunkLinks(found.map(c => ({ ...c, hash: String(c.hash) })), meta, 0.15);
        expect(chunks.find(c => c.hash === '13')).toMatchObject({ softLinked: true, linkBoost: 0.15 });
        expect(missingHardLinks).toEqual(['99']);
    });
});

describe('condition rules as the Chunk Visualizer stores them (VH-158)', () => {
    const context = buildSearchContext([
        { name: 'User', is_user: true, mes: 'Bring the lantern.' },
        { name: 'Mira', is_user: false, mes: 'The gate is shut.' },
    ], 1, [], { isGroupChat: true });
    const rule = (type, value, negated = false) => evaluateConditionRule({ type, negated, settings: { value } }, context);

    it('mean what they say', () => {
        expect([rule('pattern', 'lantern'), rule('pattern', '/gat[ae]/'), rule('pattern', 'boat')]).toEqual([true, true, false]);
        expect(rule('pattern', 'boat', true)).toBe(true);
        expect([rule('speaker', 'Mira'), rule('speaker', 'User')]).toEqual([true, false]);
        expect(['2', '>=3', '<3', '=2', '>2'].map(value => rule('messageCount', value))).toEqual([true, false, true, true, false]);
        expect([rule('isGroupChat', ''), rule('isGroupChat', '', true)]).toEqual([true, false]);
        expect([rule('randomChance', '0'), rule('randomChance', '100')]).toEqual([false, true]);
    });

    it('leave rules in the usual form alone', () => {
        const usual = { type: 'pattern', negate: true, settings: { patterns: ['lantern'], searchIn: 'assistant' } };
        expect(normalizeConditionRule(usual)).toBe(usual);
        expect(evaluateConditionRule(usual, context)).toBe(true); // only the user said it
    });

    it('find a lorebook by name and an entry by name and number', () => {
        const active = { ...context, activeLorebookEntries: [{ world: 'Fires', uid: 3, key: ['zebra', 'stripes'] }] };
        const ask = value => evaluateConditionRule({ type: 'lorebookActive', settings: { values: [value] } }, active);
        expect(['Fires', 'Fires:3', 'stripes', 'Fires:4', 'Other'].map(ask)).toEqual([true, true, true, false, false]);
    });
});
