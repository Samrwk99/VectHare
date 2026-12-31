/**
 * VH-162: two animations with the same name overwrite each other, whichever file
 * is loaded last. That gave every card of the Database Browser a heavy glow meant
 * for one small button and slowed the whole page down.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('stylesheets', () => {
    it('never define one animation name in two different ways', () => {
        const root = path.resolve(import.meta.dirname, '..');
        const files = ['.', 'ui', 'styles'].flatMap(dir => fs.readdirSync(path.join(root, dir))
            .filter(name => name.endsWith('.css')).map(name => path.join(root, dir, name)));
        const seen = new Map();
        for (const file of files) {
            const css = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
            for (const [, name, body] of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)/g)) {
                const plain = body.replace(/[\s;]/g, '');
                expect(seen.get(name) ?? plain, `${name} in ${path.basename(file)}`).toBe(plain);
                seen.set(name, plain);
            }
        }
        expect(seen.size).toBeGreaterThan(5);
    });
});
