/**
 * VH-145: a recall reuses a query vector for collections, and recent recalls,
 * with the same key. Two settings that would embed a text differently must
 * never share a key, or a collection would be searched with a vector from
 * another model or server.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../../textgen-settings.js', () => ({
    textgen_types: { OLLAMA: 'ollama', LLAMACPP: 'llamacpp', VLLM: 'vllm' },
    textgenerationwebui_settings: { server_urls: { ollama: 'http://localhost:11434', llamacpp: 'http://localhost:8080', vllm: 'http://localhost:8000' } },
}));

import { queryVectorKey } from '../core/core-vector-api.js';

const base = { vector_backend: 'standard', source: 'llamacpp', use_alt_endpoint: true, alt_endpoint_url: 'http://10.0.0.5:8081', llamacpp_max_tokens: 4096 };

describe('query vector key', () => {
    it('is the same for the same embedding configuration (settings unrelated to embedding do not matter)', () => {
        expect(queryVectorKey({ ...base, top_k: 3, score_threshold: 0.2 })).toBe(queryVectorKey({ ...base, top_k: 10, score_threshold: 0.5 }));
    });

    it.each([
        ['another provider', { source: 'ollama' }],
        ['another server address', { alt_endpoint_url: 'http://10.0.0.6:8081' }],
        ["SillyTavern's own llama.cpp address instead of the alternative one", { use_alt_endpoint: false }],
        ['another max tokens per text (long texts are split differently)', { llamacpp_max_tokens: 512 }],
        ['another backend', { vector_backend: 'qdrant' }],
    ])('differs for %s', (_label, change) => {
        expect(queryVectorKey({ ...base, ...change })).not.toBe(queryVectorKey(base));
    });

    it('differs for another model of the same provider', () => {
        const ollama = { vector_backend: 'standard', source: 'ollama', ollama_model: 'nomic-embed-text' };
        expect(queryVectorKey({ ...ollama, ollama_model: 'mxbai-embed-large' })).not.toBe(queryVectorKey(ollama));
    });
});
