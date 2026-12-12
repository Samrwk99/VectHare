import { defineConfig } from 'vitest/config';
import { fileURLToPath, URL } from 'node:url';

const extensionsStub = fileURLToPath(new URL('./tests/stubs/extensions.js', import.meta.url));
const scriptStub = fileURLToPath(new URL('./tests/stubs/script.js', import.meta.url));
const textgen_settingsStub = fileURLToPath(new URL('./tests/stubs/textgen-settings.js', import.meta.url));
const openaiStub = fileURLToPath(new URL('./tests/stubs/openai.js', import.meta.url));
const secretsStub = fileURLToPath(new URL('./tests/stubs/secrets.js', import.meta.url));
const utilsStub = fileURLToPath(new URL('./tests/stubs/utils.js', import.meta.url));
const world_infoStub = fileURLToPath(new URL('./tests/stubs/world-info.js', import.meta.url));
const tokenizersStub = fileURLToPath(new URL('./tests/stubs/tokenizers.js', import.meta.url));
const sharedStub = fileURLToPath(new URL('./tests/stubs/shared.js', import.meta.url));

export default defineConfig({
    resolve: {
        // VH-037: each alias matches a WHOLE import of SillyTavern's own module
        // (three or more "../" out of the extension), so the stub replaces the
        // entire path; the old /\/x\.js$/ patterns replaced only its end and left
        // "../../../.." in front of the stub path, so 5 test files never loaded.
        alias: [
            { find: /^(?:\.\.\/){3,}extensions\.js$/, replacement: extensionsStub },
            { find: /^(?:\.\.\/){3,}script\.js$/, replacement: scriptStub },
            { find: /^(?:\.\.\/){3,}textgen-settings\.js$/, replacement: textgen_settingsStub },
            { find: /^(?:\.\.\/){3,}openai\.js$/, replacement: openaiStub },
            { find: /^(?:\.\.\/){3,}secrets\.js$/, replacement: secretsStub },
            { find: /^(?:\.\.\/){3,}utils\.js$/, replacement: utilsStub },
            { find: /^(?:\.\.\/){3,}world-info\.js$/, replacement: world_infoStub },
            { find: /^(?:\.\.\/){3,}tokenizers\.js$/, replacement: tokenizersStub },
            { find: /^(?:\.\.\/){3}shared\.js$/, replacement: sharedStub },
        ],
    },
    test: {
        include: ['tests/**/*.test.js'],
        environment: 'node',
        globals: true,
        coverage: { provider: 'v8', reporter: ['text', 'html', 'lcov'], include: ['core/**/*.js', 'utils/**/*.js'], exclude: ['**/node_modules/**', 'tests/**'] },
        reporters: ['verbose'],
        testTimeout: 10000,
        hookTimeout: 10000
    }
});
