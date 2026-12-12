/**
 * HTML escaping (VH-023): names, lorebook entries and chunk text from cards,
 * imports and other users are put into the UI. Escaping must hold in element
 * text and in quoted attributes.
 */
import { describe, it, expect } from 'vitest';
import { escapeHtml, html, rawHtml } from '../utils/html.js';

describe('escapeHtml', () => {
    it('escapes every character that can open a tag, end an attribute or start an entity', () => {
        expect(escapeHtml(`<img src=x onerror="a('b')">&\``)).toBe('&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;&#96;');
    });

    it('cannot be broken out of a quoted attribute', () => {
        const name = `" onmouseover="alert(1)`;
        const single = `' onfocus='alert(1)`;
        expect(`<div title="${escapeHtml(name)}">`).not.toMatch(/"\s+onmouseover=/);
        expect(`<div title='${escapeHtml(single)}'>`).not.toMatch(/'\s+onfocus=/);
    });

    it('escapes an ampersand once (an entity in the text stays visible as written)', () => {
        expect(escapeHtml('&lt;b&gt;')).toBe('&amp;lt;b&amp;gt;');
    });

    it('turns null and undefined into nothing and other values into their text', () => {
        expect(escapeHtml(null)).toBe('');
        expect(escapeHtml(undefined)).toBe('');
        expect(escapeHtml(0)).toBe('0');
        expect(escapeHtml(false)).toBe('false');
        expect(escapeHtml({ toString: () => '<x>' })).toBe('&lt;x&gt;');
    });
});

describe('html template', () => {
    it('escapes every value put into it', () => {
        const name = '<script>alert(1)</script>';
        expect(html`<span title="${name}">${name}</span>`)
            .toBe('<span title="&lt;script&gt;alert(1)&lt;/script&gt;">&lt;script&gt;alert(1)&lt;/script&gt;</span>');
    });

    it('escapes each item of a list and joins them', () => {
        expect(html`<ul>${['<a>', '<b>']}</ul>`).toBe('<ul>&lt;a&gt;&lt;b&gt;</ul>');
    });

    it('inserts trusted HTML only when marked with rawHtml, also inside a list', () => {
        const icon = rawHtml('<i class="fa"></i>');
        expect(html`<b>${icon}</b>`).toBe('<b><i class="fa"></i></b>');
        expect(html`${[icon, '<x>']}`).toBe('<i class="fa"></i>&lt;x&gt;');
        // a fragment passed as a plain string is text, not markup
        expect(html`<p>${'<i class="fa"></i>'}</p>`).toBe('<p>&lt;i class=&quot;fa&quot;&gt;&lt;/i&gt;</p>');
    });

    it('treats null and undefined values as empty', () => {
        expect(html`a${null}b${undefined}c`).toBe('abc');
    });
});
