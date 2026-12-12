/**
 * VH-043: a user pattern with nested unbounded repetition (catastrophic
 * backtracking) froze the page on every generation. Such patterns are spotted
 * before they run; ordinary patterns must still work.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { riskyRegexReason, safePatternTest, resetSafeRegexState, MAX_PATTERN_SCAN_CHARS } from '../core/safe-regex.js';

describe('riskyRegexReason', () => {
    it.each([
        '(a+)+$',
        '(\\w+\\s?)*$',
        '^(\\d+)*x',
        '(x*)*y',
        '(?:[a-z]+)+!',
        '((ab)*)+c',
        '(a+|b)+$',
        '(?<word>\\w+)+:',
    ])('flags %s', (source) => {
        expect(riskyRegexReason(source)).toMatch(/repeated group/);
    });

    it.each([
        'dragon',
        '\\bking\\b',
        '(\\s*\\n)+',
        '(ab)+',
        '[a-z]+@[a-z]+\\.com',
        '(?:foo|bar)+',
        '(a+)?b',
        '(?=\\w+)\\w',
        '\\p{L}+',
        '(a{2})+',
    ])('leaves the ordinary pattern %s alone', (source) => {
        expect(riskyRegexReason(source)).toBeNull();
    });

    it('does not fail on unusual input', () => {
        expect(riskyRegexReason('')).toBeNull();
        expect(riskyRegexReason(null)).toBeNull();
        expect(riskyRegexReason('(unclosed')).toBeNull();
        expect(riskyRegexReason('[(a+)+]')).toBeNull(); // inside a character class: plain characters
    });
});

describe('safePatternTest', () => {
    beforeEach(() => resetSafeRegexState());

    it('matches ordinary patterns as RegExp.test does', () => {
        expect(safePatternTest(/dragon/i, 'The DRAGON sleeps')).toBe(true);
        expect(safePatternTest(/griffin/, 'The dragon sleeps')).toBe(false);
    });

    it('skips a risky pattern (no match) instead of running it, and returns at once', () => {
        const started = Date.now();
        // 30 a's and no match: the plain regex would backtrack for a very long time
        expect(safePatternTest(/(a+)+$/, 'a'.repeat(30) + '!')).toBe(false);
        expect(Date.now() - started).toBeLessThan(200);
    });

    it('scans only the most recent part of a long text', () => {
        const old = 'MARKER' + 'x'.repeat(MAX_PATTERN_SCAN_CHARS + 10);
        expect(safePatternTest(/MARKER/, old)).toBe(false);
        expect(safePatternTest(/MARKER/, 'x'.repeat(MAX_PATTERN_SCAN_CHARS + 10) + 'MARKER')).toBe(true);
    });

    it('does not carry a global regex position from one test to the next', () => {
        const regex = /king/g;
        expect(safePatternTest(regex, 'the king')).toBe(true);
        expect(safePatternTest(regex, 'the king')).toBe(true);
    });
});
