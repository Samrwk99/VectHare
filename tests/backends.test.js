/**
 * Backend Unit Tests
 * Tests for all four vector backends: Standard, LanceDB, Qdrant, Milvus
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock getRequestHeaders before importing backends
vi.mock('../../../../../script.js', () => ({
    getRequestHeaders: vi.fn(() => ({
        'Content-Type': 'application/json',
        'X-CSRF-Token': 'test-token',
    })),
}));

// Mock extensions.js
vi.mock('../../../../extensions.js', () => ({
    extension_settings: {
        apiUrl: 'http://localhost:5100',
        apiKey: 'test-api-key',
    },
}));

// Mock textgen-settings.js
vi.mock('../../../../textgen-settings.js', () => ({
    textgen_types: {
        OLLAMA: 'ollama',
        LLAMACPP: 'llamacpp',
        VLLM: 'vllm',
    },
    textgenerationwebui_settings: {
        server_urls: {
            ollama: 'http://localhost:11434',
            llamacpp: 'http://localhost:8080',
            vllm: 'http://localhost:8000',
        },
    },
}));

// Mock openai.js
vi.mock('../../../../openai.js', () => ({
    oai_settings: {
        vertexai_auth_mode: 'service_account',
        vertexai_region: 'us-central1',
        vertexai_express_project_id: 'test-project',
    },
}));

// Mock secrets.js
vi.mock('../../../../secrets.js', () => ({
    secret_state: {},
}));

// Mock providers.js
vi.mock('../core/providers.js', () => ({
    getValidProviderIds: vi.fn(() => ['transformers', 'openai', 'cohere', 'ollama']),
    getModelField: vi.fn((source) => {
        const modelFields = {
            openai: 'openai_model',
            cohere: 'cohere_model',
            ollama: 'ollama_model',
            transformers: null,
        };
        return modelFields[source] || null;
    }),
}));

// Mock constants.js
vi.mock('../core/constants.js', () => ({
    VECTOR_LIST_LIMIT: 10000,
}));

// Import backends after mocks are set up
import { StandardBackend } from '../backends/standard.js';
import { LanceDBBackend } from '../backends/lancedb.js';
import { QdrantBackend } from '../backends/qdrant.js';
import { MilvusBackend } from '../backends/milvus.js';
import { VectorBackend } from '../backends/backend-interface.js';
import { llamaCppMaxTokens, LLAMACPP_DEFAULT_MAX_TOKENS } from '../backends/provider-params.js';

// =============================================================================
// TEST UTILITIES
// =============================================================================

/**
 * Create a mock fetch response
 */
function mockFetchResponse(data, options = {}) {
    return Promise.resolve({
        ok: options.ok !== false,
        status: options.status || 200,
        statusText: options.statusText || 'OK',
        json: () => Promise.resolve(data),
        text: () => Promise.resolve(JSON.stringify(data)),
    });
}

/**
 * Create a mock fetch error response
 */
function mockFetchError(status, message) {
    return Promise.resolve({
        ok: false,
        status,
        statusText: message,
        json: () => Promise.reject(new Error('Not JSON')),
        text: () => Promise.resolve(message),
    });
}

/**
 * Default test settings
 */
const defaultSettings = {
    source: 'transformers',
    score_threshold: 0.25,
    openai_model: 'text-embedding-ada-002',
    cohere_model: 'embed-english-v3.0',
    ollama_model: 'mxbai-embed-large',
};

/**
 * Sample test items for insertion
 */
const sampleItems = [
    { hash: 12345, text: 'Hello world', index: 0, vector: [0.1, 0.2, 0.3] },
    { hash: 67890, text: 'Test message', index: 1, vector: [0.4, 0.5, 0.6] },
];

// =============================================================================
// VECTOR BACKEND INTERFACE TESTS
// =============================================================================

describe('VectorBackend Interface', () => {
    it('should throw errors for unimplemented methods', async () => {
        const backend = new VectorBackend();

        await expect(backend.initialize({})).rejects.toThrow('Backend must implement initialize()');
        await expect(backend.healthCheck()).rejects.toThrow('Backend must implement healthCheck()');
        await expect(backend.getSavedHashes('col', {})).rejects.toThrow('Backend must implement getSavedHashes()');
        await expect(backend.insertVectorItems('col', [], {})).rejects.toThrow('Backend must implement insertVectorItems()');
        await expect(backend.deleteVectorItems('col', [], {})).rejects.toThrow('Backend must implement deleteVectorItems()');
        await expect(backend.queryCollection('col', 'text', 5, {})).rejects.toThrow('Backend must implement queryCollection()');
        await expect(backend.queryMultipleCollections([], 'text', 5, 0.5, {})).rejects.toThrow('Backend must implement queryMultipleCollections()');
        await expect(backend.purgeVectorIndex('col', {})).rejects.toThrow('Backend must implement purgeVectorIndex()');
        await expect(backend.purgeFileVectorIndex('col', {})).rejects.toThrow('Backend must implement purgeFileVectorIndex()');
        await expect(backend.purgeAllVectorIndexes({})).rejects.toThrow('Backend must implement purgeAllVectorIndexes()');
    });

    it('should return false for supportsHybridSearch by default', () => {
        const backend = new VectorBackend();
        expect(backend.supportsHybridSearch()).toBe(false);
    });

    it('should fallback to queryCollection for hybridQuery', async () => {
        const backend = new VectorBackend();
        // hybridQuery calls queryCollection which throws
        await expect(backend.hybridQuery('col', 'text', 5, {})).rejects.toThrow('Backend must implement queryCollection()');
    });
});

// =============================================================================
// STANDARD BACKEND TESTS
// =============================================================================

describe('StandardBackend', () => {
    let backend;
    let fetchMock;

    beforeEach(() => {
        backend = new StandardBackend();
        fetchMock = vi.fn();
        global.fetch = fetchMock;
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('initialize', () => {
        it('should initialize with plugin available', async () => {
            fetchMock
                .mockResolvedValueOnce(mockFetchResponse({}, { ok: true })) // health check
                .mockResolvedValueOnce(mockFetchResponse({})); // init

            await backend.initialize(defaultSettings);

            expect(backend.pluginAvailable).toBe(true);
            expect(fetchMock).toHaveBeenCalledWith('/api/plugins/similharity/health');
        });

        it('should initialize without plugin when health check fails', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchError(404, 'Not Found'));

            await backend.initialize(defaultSettings);

            expect(backend.pluginAvailable).toBe(false);
        });

        it('should handle network errors during initialization', async () => {
            fetchMock.mockRejectedValueOnce(new Error('Network error'));

            await backend.initialize(defaultSettings);

            expect(backend.pluginAvailable).toBe(false);
        });
    });

    describe('healthCheck', () => {
        it('should return true when ST API is available', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({}));

            const result = await backend.healthCheck();

            expect(result).toBe(true);
            expect(fetchMock).toHaveBeenCalledWith('/api/vector/list', expect.any(Object));
        });

        it('should return true even on 500 status (collection not found)', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({}, { ok: false, status: 500 }));

            const result = await backend.healthCheck();

            expect(result).toBe(true);
        });

        it('should return false on network error', async () => {
            fetchMock.mockRejectedValueOnce(new Error('Network error'));

            const result = await backend.healthCheck();

            expect(result).toBe(false);
        });
    });

    describe('getSavedHashes', () => {
        it('should return array of hashes', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse([12345, 67890]));

            const result = await backend.getSavedHashes('test-collection', defaultSettings);

            expect(result).toEqual([12345, 67890]);
        });

        // VH-098: SillyTavern answers a missing collection with [] (200); a 500 is a
        // real failure and must not read as "nothing stored".
        it('should throw on 500 status', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchError(500, 'Internal Server Error'));

            await expect(backend.getSavedHashes('test-collection', defaultSettings)).rejects.toThrow('500');
        });

        it('should throw on other errors', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchError(403, 'Forbidden'));

            await expect(backend.getSavedHashes('test-collection', defaultSettings))
                .rejects.toThrow('Failed to get saved hashes');
        });
    });

    describe('insertVectorItems', () => {
        beforeEach(async () => {
            // Initialize with plugin available
            fetchMock
                .mockResolvedValueOnce(mockFetchResponse({}, { ok: true }))
                .mockResolvedValueOnce(mockFetchResponse({}));
            await backend.initialize(defaultSettings);
            fetchMock.mockClear();
        });

        it('should insert items via plugin API when available', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({}));

            await backend.insertVectorItems('test-collection', sampleItems, defaultSettings);

            expect(fetchMock).toHaveBeenCalledWith(
                '/api/plugins/similharity/chunks/insert',
                expect.objectContaining({
                    method: 'POST',
                })
            );
        });

        it('should skip empty items array', async () => {
            await backend.insertVectorItems('test-collection', [], defaultSettings);

            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('should throw on insert failure', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchError(500, 'Insert failed'));

            await expect(backend.insertVectorItems('test-collection', sampleItems, defaultSettings))
                .rejects.toThrow('Failed to insert vectors');
        });
    });

    describe('insertVectorItems without plugin', () => {
        beforeEach(async () => {
            // Initialize without plugin
            fetchMock.mockResolvedValueOnce(mockFetchError(404, 'Not Found'));
            await backend.initialize(defaultSettings);
            fetchMock.mockClear();
        });

        it('should insert items via native API when plugin unavailable', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({}));

            await backend.insertVectorItems('test-collection', sampleItems, defaultSettings);

            expect(fetchMock).toHaveBeenCalledWith(
                '/api/vector/insert',
                expect.objectContaining({
                    method: 'POST',
                })
            );
        });
    });

    describe('deleteVectorItems', () => {
        it('should delete items successfully', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({}));

            await backend.deleteVectorItems('test-collection', [12345, 67890], defaultSettings);

            expect(fetchMock).toHaveBeenCalledWith(
                '/api/vector/delete',
                expect.objectContaining({
                    method: 'POST',
                })
            );
        });

        it('should throw on delete failure', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchError(500, 'Delete failed'));

            await expect(backend.deleteVectorItems('test-collection', [12345], defaultSettings))
                .rejects.toThrow('Failed to delete vectors');
        });
    });

    describe('queryCollection', () => {
        it('should query and return results', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({
                hashes: [12345, 67890],
                metadata: [
                    { text: 'Result 1', score: 0.9 },
                    { text: 'Result 2', score: 0.8 },
                ],
            }));

            const result = await backend.queryCollection('test-collection', 'search query', 5, defaultSettings);

            expect(result.hashes).toEqual([12345, 67890]);
            expect(result.metadata).toHaveLength(2);
            expect(result.metadata[0].score).toBe(0.9);
        });

        it('should include pre-computed query vector when provided', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({ hashes: [], metadata: [] }));

            const queryVector = [0.1, 0.2, 0.3];
            await backend.queryCollection('test-collection', 'search query', 5, defaultSettings, queryVector);

            const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(callBody.embeddings).toBeDefined();
            expect(callBody.embeddings['search query']).toEqual(queryVector);
        });

        it('should throw on query failure', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchError(500, 'Query failed'));

            await expect(backend.queryCollection('test-collection', 'search', 5, defaultSettings))
                .rejects.toThrow('Failed to query collection');
        });
    });

    describe('search through the plugin (VH-097)', () => {
        beforeEach(() => { backend.pluginAvailable = true; });

        it('uses the plugin search, which returns real similarity scores, and passes a ready query vector', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({ results: [{ hash: 1, text: 'One', score: 0.83, metadata: { index: 4 } }] }));
            const result = await backend.queryCollection('c', 'question', 5, defaultSettings, [0.1, 0.2]);
            expect(fetchMock.mock.calls[0][0]).toBe('/api/plugins/similharity/chunks/query');
            const body = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(body.queryVector).toEqual([0.1, 0.2]);
            expect(body.backend).toBe('vectra');
            expect(result.metadata[0]).toMatchObject({ hash: 1, text: 'One', score: 0.83, index: 4 });
        });

        it("falls back to SillyTavern's search when the plugin search fails", async () => {
            fetchMock
                .mockResolvedValueOnce(mockFetchError(500, 'plugin down'))
                .mockResolvedValueOnce(mockFetchResponse({ hashes: [7], metadata: [{ text: 'Seven' }] }));
            const result = await backend.queryCollection('c', 'question', 5, defaultSettings);
            expect(fetchMock.mock.calls[1][0]).toBe('/api/vector/query');
            expect(result.hashes).toEqual([7]);
        });
    });

    describe('embedQuery (VH-145: one query embedding shared by every collection)', () => {
        beforeEach(() => { backend.pluginAvailable = true; });

        // The shared vector must be the one the plugin's own search would make:
        // every field that reaches the embedding provider has to be identical.
        const routingOnly = ['text', 'searchText', 'isQuery', 'collectionId', 'topK', 'threshold', 'backend', 'queryVector'];
        const embeddingFields = body => Object.fromEntries(Object.entries(body).filter(([k]) => !routingOnly.includes(k)));

        it.each([
            ['llama.cpp at its own address', { source: 'llamacpp', use_alt_endpoint: true, alt_endpoint_url: 'http://10.0.0.5:8081', llamacpp_max_tokens: 2048 }],
            ['Ollama with keep', { source: 'ollama', use_alt_endpoint: true, alt_endpoint_url: 'http://10.0.0.5:11434', ollama_keep: true }],
            ['Cohere (asymmetric: query input type)', { source: 'cohere' }],
            ['Transformers', { source: 'transformers' }],
        ])('sends the same embedding fields as its own search: %s', async (_label, extra) => {
            const settings = { ...defaultSettings, ...extra };
            fetchMock.mockResolvedValue(mockFetchResponse({ embedding: [0.5, 0.5], results: [] }));
            await backend.embedQuery('question', settings);
            await backend.queryCollection('c', 'question', 5, settings);
            const [embedCall, searchCall] = fetchMock.mock.calls;
            expect(embedCall[0]).toBe('/api/plugins/similharity/get-embedding');
            const embedBody = JSON.parse(embedCall[1].body);
            expect(embedBody.isQuery).toBe(true);
            expect(embedBody.text).toBe('question');
            expect(embeddingFields(embedBody)).toEqual(embeddingFields(JSON.parse(searchCall[1].body)));
        });

        it.each([
            ['the plugin is not installed', () => { backend.pluginAvailable = false; }],
            ['the request fails', () => fetchMock.mockResolvedValueOnce(mockFetchError(500, 'down'))],
            ['the answer is not a usable vector', () => fetchMock.mockResolvedValueOnce(mockFetchResponse({ embedding: [0.1, Number.NaN] }))],
            ['the answer is empty', () => fetchMock.mockResolvedValueOnce(mockFetchResponse({ embedding: [] }))],
            ['the network throws', () => fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))],
        ])('returns null (each search then embeds as before) when %s', async (_label, arrange) => {
            arrange();
            await expect(backend.embedQuery('question', defaultSettings)).resolves.toBeNull();
        });
    });

    describe('queryMultipleCollections', () => {
        it('should query multiple collections', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({
                'col1': { hashes: [1], metadata: [{ text: 'A', score: 0.9 }] },
                'col2': { hashes: [2], metadata: [{ text: 'B', score: 0.8 }] },
            }));

            const result = await backend.queryMultipleCollections(
                ['col1', 'col2'],
                'search',
                5,
                0.25,
                defaultSettings
            );

            expect(result.col1.hashes).toEqual([1]);
            expect(result.col2.hashes).toEqual([2]);
            expect(result.col2.metadata[0]).toMatchObject({ text: 'B', score: 0.8 });
        });

        it('should fallback to individual queries on multi-query failure', async () => {
            // First call fails (multi-query)
            fetchMock
                .mockResolvedValueOnce(mockFetchError(404, 'Not Found'))
                // Individual queries succeed
                .mockResolvedValueOnce(mockFetchResponse({ hashes: [1], metadata: [{ text: 'A', score: 0.9 }] }))
                .mockResolvedValueOnce(mockFetchResponse({ hashes: [2], metadata: [{ text: 'B', score: 0.8 }] }));

            const result = await backend.queryMultipleCollections(
                ['col1', 'col2'],
                'search',
                5,
                0.25,
                defaultSettings
            );

            // each collection keeps its own results, not the other's
            expect(result.col1.hashes).toEqual([1]);
            expect(result.col2.hashes).toEqual([2]);
            expect(fetchMock).toHaveBeenCalledTimes(3);
        });
    });

    describe('purgeVectorIndex', () => {
        it('should purge only the requested Vectra source/model through the plugin', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({ success: true }));

            await backend.purgeVectorIndex('test-collection', defaultSettings);

            expect(fetchMock).toHaveBeenCalledWith(
                '/api/plugins/similharity/chunks/purge',
                expect.objectContaining({ method: 'POST' })
            );
            expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
                backend: 'vectra',
                collectionId: 'test-collection',
                source: defaultSettings.source,
            });
        });

        it('should throw on scoped purge failure without a native fallback', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchError(500, 'Purge failed'));

            await expect(backend.purgeVectorIndex('test-collection', defaultSettings))
                .rejects.toThrow('Failed to purge scoped Vectra index');
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });
    });

    describe('purgeAllVectorIndexes', () => {
        it('refuses unscoped deletion of the shared SillyTavern vector directory', async () => {
            await expect(backend.purgeAllVectorIndexes(defaultSettings))
                .rejects.toThrow('Unsafe global purge');
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    describe('supportsHybridSearch', () => {
        it('should return false (no native hybrid support)', () => {
            expect(backend.supportsHybridSearch()).toBe(false);
        });
    });
});

// =============================================================================
// LANCEDB BACKEND TESTS
// =============================================================================

describe('LanceDBBackend', () => {
    let backend;
    let fetchMock;

    beforeEach(() => {
        backend = new LanceDBBackend();
        fetchMock = vi.fn();
        global.fetch = fetchMock;
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('initialize', () => {
        it('should initialize via plugin API', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({}));

            await backend.initialize(defaultSettings);

            expect(fetchMock).toHaveBeenCalledWith(
                '/api/plugins/similharity/backend/init/lancedb',
                expect.objectContaining({ method: 'POST' })
            );
        });

        it('should throw on initialization failure', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchError(500, 'Init failed'));

            await expect(backend.initialize(defaultSettings))
                .rejects.toThrow('Failed to initialize LanceDB');
        });
    });

    describe('healthCheck', () => {
        it('should return true when healthy', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({ healthy: true }));

            const result = await backend.healthCheck();

            expect(result).toBe(true);
            expect(fetchMock).toHaveBeenCalledWith(
                '/api/plugins/similharity/backend/health/lancedb',
                expect.any(Object)
            );
        });

        it('should return false when unhealthy', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({ healthy: false }));

            const result = await backend.healthCheck();

            expect(result).toBe(false);
        });

        it('should return false on error', async () => {
            fetchMock.mockRejectedValueOnce(new Error('Network error'));

            const result = await backend.healthCheck();

            expect(result).toBe(false);
        });
    });

    describe('_stripRegistryPrefix', () => {
        it('should strip backend:source: prefix', () => {
            expect(backend._stripRegistryPrefix('lancedb:transformers:my-collection'))
                .toBe('my-collection');
        });

        it('should strip source: prefix (old format)', () => {
            expect(backend._stripRegistryPrefix('transformers:my-collection'))
                .toBe('my-collection');
        });

        it('should return plain collection ID unchanged', () => {
            expect(backend._stripRegistryPrefix('my-collection'))
                .toBe('my-collection');
        });

        it('should handle null/undefined', () => {
            expect(backend._stripRegistryPrefix(null)).toBe(null);
            expect(backend._stripRegistryPrefix(undefined)).toBe(undefined);
        });
    });

    describe('getSavedHashes', () => {
        it('should return hashes from response', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({
                items: [{ hash: 12345 }, { hash: 67890 }], complete: true, // VH-027: complete hash list
            }));

            const result = await backend.getSavedHashes('test-collection', defaultSettings);

            expect(result).toEqual([12345, 67890]);
        });
    });

    describe('insertVectorItems', () => {
        it('should insert items with metadata', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({}));

            const itemsWithMetadata = [
                { hash: 12345, text: 'Test', index: 0, keywords: ['test'], importance: 0.8 },
            ];

            await backend.insertVectorItems('test-collection', itemsWithMetadata, defaultSettings);

            const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(callBody.backend).toBe('lancedb');
            expect(callBody.items[0].metadata.keywords).toEqual(['test']);
            expect(callBody.items[0].metadata.importance).toBe(0.8);
        });
    });

    describe('queryCollection', () => {
        it('should query and return formatted results', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({
                results: [
                    { hash: 12345, text: 'Result 1', score: 0.9, metadata: { index: 0 } },
                    { hash: 67890, text: 'Result 2', score: 0.8, metadata: { index: 1 } },
                ],
            }));

            const result = await backend.queryCollection('test-collection', 'search', 5, defaultSettings);

            expect(result.hashes).toEqual([12345, 67890]);
            expect(result.metadata[0].score).toBe(0.9);
            expect(result.metadata[0].text).toBe('Result 1');
        });
    });

    describe('supportsHybridSearch', () => {
        it('should return false (no native hybrid support)', () => {
            expect(backend.supportsHybridSearch()).toBe(false);
        });
    });
});

// =============================================================================
// QDRANT BACKEND TESTS
// =============================================================================

describe('QdrantBackend', () => {
    let backend;
    let fetchMock;

    beforeEach(() => {
        backend = new QdrantBackend();
        fetchMock = vi.fn();
        global.fetch = fetchMock;
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('initialize', () => {
        it('should initialize local Qdrant', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({}));

            const settings = {
                ...defaultSettings,
                qdrant_use_cloud: false,
                qdrant_host: 'localhost',
                qdrant_port: 6333,
            };

            await backend.initialize(settings);

            const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(callBody.host).toBe('localhost');
            expect(callBody.port).toBe(6333);
            expect(callBody.url).toBeNull();
        });

        it('should initialize Qdrant Cloud', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({}));

            const settings = {
                ...defaultSettings,
                qdrant_use_cloud: true,
                qdrant_url: 'https://my-cluster.cloud.qdrant.io',
                qdrant_api_key: 'my-api-key',
            };

            await backend.initialize(settings);

            const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(callBody.url).toBe('https://my-cluster.cloud.qdrant.io');
            expect(callBody.apiKey).toBe('my-api-key');
            expect(callBody.host).toBeNull();
        });
    });

    describe('healthCheck', () => {
        it('should return true when healthy', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({ healthy: true }));

            const result = await backend.healthCheck();

            expect(result).toBe(true);
        });
    });

    describe('_stripRegistryPrefix', () => {
        it('should strip backend:source: prefix', () => {
            expect(backend._stripRegistryPrefix('qdrant:openai:my-collection'))
                .toBe('my-collection');
        });
    });

    describe('_parseCollectionId', () => {
        it('should parse new format (vh:type:id)', () => {
            const result = backend._parseCollectionId('vh:chat:abc123');
            expect(result.type).toBe('chat');
            expect(result.sourceId).toBe('abc123');
        });

        it('should parse legacy format (vecthare_type_id)', () => {
            const result = backend._parseCollectionId('vecthare_chat_abc123');
            expect(result.type).toBe('chat');
            expect(result.sourceId).toBe('abc123');
        });

        it('should handle registry key prefix', () => {
            const result = backend._parseCollectionId('qdrant:transformers:vh:chat:abc123');
            expect(result.type).toBe('chat');
            expect(result.sourceId).toBe('abc123');
        });
    });

    describe('multitenancy mode', () => {
        it('should use shared collection in multitenancy mode', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({ items: [], hasMore: false, total: 0 }));

            const settings = { ...defaultSettings, qdrant_multitenancy: true };
            await backend.getSavedHashes('vh:chat:abc123', settings);

            const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(callBody.collectionId).toBe('vecthare_multitenancy');
            expect(callBody.filter).toBeDefined();
            expect(callBody.filter.must[0].key).toBe('content_type');
        });

        it('should use separate collections in non-multitenancy mode', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({ items: [], hasMore: false, total: 0 }));

            const settings = { ...defaultSettings, qdrant_multitenancy: false };
            await backend.getSavedHashes('vh:chat:abc123', settings);

            const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(callBody.collectionId).toBe('vh:chat:abc123');
            expect(callBody.filter).toBeUndefined();
        });
    });

    describe('insertVectorItems', () => {
        it('should add content_type in multitenancy mode', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({}));

            const settings = { ...defaultSettings, qdrant_multitenancy: true };
            await backend.insertVectorItems('vh:chat:abc123', sampleItems, settings);

            const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(callBody.items[0].metadata.content_type).toBe('vh:chat:abc123');
        });

        it('should batch large insertions', async () => {
            // Create 150 items (should be split into 2 batches of 100)
            const manyItems = Array.from({ length: 150 }, (_, i) => ({
                hash: i,
                text: `Item ${i}`,
                index: i,
            }));

            fetchMock
                .mockResolvedValueOnce(mockFetchResponse({}))
                .mockResolvedValueOnce(mockFetchResponse({}));

            await backend.insertVectorItems('test-collection', manyItems, defaultSettings);

            expect(fetchMock).toHaveBeenCalledTimes(2);
        });
    });

    describe('embedding provider endpoint forwarding', () => {
        it('uses the configured llama.cpp URL for Qdrant inserts, queries, hybrid searches, and re-embedding', async () => {
            const settings = {
                ...defaultSettings,
                source: 'llamacpp',
                use_alt_endpoint: true,
                alt_endpoint_url: 'http://127.0.0.1:9977',
                qdrant_use_cloud: true,
                qdrant_url: 'https://example.qdrant.io',
            };
            fetchMock.mockResolvedValue(mockFetchResponse({ results: [] }));

            await backend.insertVectorItems('vh:chat:test', sampleItems, settings);
            await backend.queryCollection('vh:chat:test', 'hello', 5, settings);
            await backend.queryMultipleCollections(['vh:chat:test'], 'hello', 5, 0, settings);
            await backend.hybridQuery('vh:chat:test', 'hello', 5, settings);
            await backend.updateChunkText('vh:chat:test', 12345, 'updated text', settings);

            const requestUrls = fetchMock.mock.calls.map(([url]) => url);
            expect(requestUrls).toEqual([
                '/api/plugins/similharity/chunks/insert',
                '/api/plugins/similharity/chunks/query',
                '/api/plugins/similharity/chunks/query',
                '/api/plugins/similharity/chunks/hybrid-query',
                '/api/plugins/similharity/chunks/12345/text',
            ]);
            const payloads = fetchMock.mock.calls.map(([, options]) => JSON.parse(options.body));
            for (const payload of payloads) {
                expect(payload.apiUrl).toBe('http://127.0.0.1:9977');
                expect(payload.source).toBe('llamacpp');
                expect(payload.apiUrl).not.toBe(settings.qdrant_url);
            }
        });

        it('uses the SillyTavern llama.cpp URL when the override is disabled', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({ results: [] }));
            await backend.queryCollection('test', 'hello', 5, {
                ...defaultSettings,
                source: 'llamacpp',
                use_alt_endpoint: false,
                alt_endpoint_url: 'http://127.0.0.1:9977',
            });
            const body = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(body.apiUrl).toBe('http://localhost:8080');
        });

        it('preserves Ollama endpoint, model and keep flags', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({ results: [] }));
            await backend.queryCollection('test', 'hello', 5, {
                ...defaultSettings,
                source: 'ollama',
                use_alt_endpoint: true,
                alt_endpoint_url: 'http://127.0.0.1:11499',
                ollama_keep: true,
            });
            const body = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(body.apiUrl).toBe('http://127.0.0.1:11499');
            expect(body.model).toBe('mxbai-embed-large');
            expect(body.keep).toBe(true);
        });

        it('does not add an embedding URL for Transformers', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({ results: [] }));
            await backend.queryCollection('test', 'hello', 5, defaultSettings);
            const body = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(body.apiUrl).toBeUndefined();
        });
    });

    describe('supportsHybridSearch', () => {
        it('should return true', () => {
            expect(backend.supportsHybridSearch()).toBe(true);
        });
    });

    describe('hybridQuery', () => {
        it('should call hybrid endpoint with options', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({
                results: [{ hash: 12345, text: 'Result', score: 0.9 }],
            }));

            const result = await backend.hybridQuery('test-collection', 'search', 5, defaultSettings, {
                vectorWeight: 0.7,
                textWeight: 0.3,
                fusionMethod: 'rrf',
            });

            expect(fetchMock).toHaveBeenCalledWith(
                '/api/plugins/similharity/chunks/hybrid-query',
                expect.any(Object)
            );
            expect(result.metadata[0].hybridSearch).toBe(true);
        });

        it('should fallback to regular query on hybrid failure', async () => {
            fetchMock
                .mockResolvedValueOnce(mockFetchError(404, 'Hybrid not available'))
                .mockResolvedValueOnce(mockFetchResponse({
                    results: [{ hash: 12345, text: 'Result', score: 0.9 }],
                }));

            const result = await backend.hybridQuery('test-collection', 'search', 5, defaultSettings);

            expect(result.hashes).toEqual([12345]);
        });
    });
});

// =============================================================================
// MILVUS BACKEND TESTS
// =============================================================================

describe('MilvusBackend', () => {
    let backend;
    let fetchMock;

    beforeEach(() => {
        backend = new MilvusBackend();
        fetchMock = vi.fn();
        global.fetch = fetchMock;
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('initialize', () => {
        it('should initialize with auto-detected dimensions', async () => {
            fetchMock
                .mockResolvedValueOnce(mockFetchResponse({
                    success: true,
                    embedding: new Array(384).fill(0),
                }))
                .mockResolvedValueOnce(mockFetchResponse({}));

            await backend.initialize(defaultSettings);

            const initCallBody = JSON.parse(fetchMock.mock.calls[1][1].body);
            expect(initCallBody.dimensions).toBe(384);
        });

        it('should use manual dimensions when provided', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({}));

            const settings = { ...defaultSettings, milvus_dimensions: 768 };
            await backend.initialize(settings);

            const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(callBody.dimensions).toBe(768);
        });

        it('should initialize with connection settings', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({}));

            const settings = {
                ...defaultSettings,
                milvus_dimensions: 384,
                milvus_host: 'milvus.example.com',
                milvus_port: 19530,
                milvus_username: 'user',
                milvus_password: 'pass',
                milvus_token: 'token123',
            };

            await backend.initialize(settings);

            const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(callBody.host).toBe('milvus.example.com');
            expect(callBody.port).toBe(19530);
            expect(callBody.username).toBe('user');
            expect(callBody.password).toBe('pass');
            expect(callBody.token).toBe('token123');
        });
    });

    describe('healthCheck', () => {
        it('should return true when healthy', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({ healthy: true }));

            const result = await backend.healthCheck();

            expect(result).toBe(true);
            expect(fetchMock).toHaveBeenCalledWith(
                '/api/plugins/similharity/backend/health/milvus',
                expect.any(Object)
            );
        });
    });

    describe('_parseCollectionId', () => {
        it('should parse new format (vh:type:id)', () => {
            const result = backend._parseCollectionId('vh:lorebook:world_info_123');
            expect(result.type).toBe('lorebook');
            expect(result.sourceId).toBe('world_info_123');
        });

        it('should parse legacy format (vecthare_type_id)', () => {
            const result = backend._parseCollectionId('vecthare_doc_char_456');
            expect(result.type).toBe('doc');
            expect(result.sourceId).toBe('char_456');
        });

        it('should handle unknown format with fallback', () => {
            const result = backend._parseCollectionId('unknown_format');
            expect(result.type).toBe('chat');
            expect(result.sourceId).toBe('unknown_format');
        });
    });

    describe('multitenancy', () => {
        it('should always use vecthare_main collection', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({ items: [], hasMore: false, total: 0 }));

            await backend.getSavedHashes('vh:chat:abc123', defaultSettings);

            const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(callBody.collectionId).toBe('vecthare_main');
            expect(callBody.filters.type).toBe('chat');
            expect(callBody.filters.sourceId).toBe('abc123');
        });
    });

    describe('insertVectorItems', () => {
        it('should insert with filters for multitenancy', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({}));

            await backend.insertVectorItems('vh:chat:abc123', sampleItems, defaultSettings);

            const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(callBody.collectionId).toBe('vecthare_main');
            expect(callBody.filters.type).toBe('chat');
            expect(callBody.filters.sourceId).toBe('abc123');
        });
    });

    describe('queryCollection', () => {
        it('should query with filters', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({
                results: [{ hash: 12345, text: 'Result', score: 0.9 }],
            }));

            const result = await backend.queryCollection('vh:chat:abc123', 'search', 5, defaultSettings);

            const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(callBody.filters.type).toBe('chat');
            expect(result.hashes).toEqual([12345]);
        });
    });

    describe('purgeVectorIndex', () => {
        it('should purge with tenant filters', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({}));

            await backend.purgeVectorIndex('vh:chat:abc123', defaultSettings);

            const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(callBody.collectionId).toBe('vecthare_main');
            expect(callBody.filters.type).toBe('chat');
        });
    });

    describe('purgeAllVectorIndexes', () => {
        it('refuses unscoped deletion of the shared Milvus collection', async () => {
            await expect(backend.purgeAllVectorIndexes(defaultSettings))
                .rejects.toThrow('Unsafe global purge');
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    describe('supportsHybridSearch', () => {
        it('should return true', () => {
            expect(backend.supportsHybridSearch()).toBe(true);
        });
    });

    describe('hybridQuery', () => {
        it('should call hybrid endpoint with filters', async () => {
            fetchMock.mockResolvedValueOnce(mockFetchResponse({
                results: [{ hash: 12345, text: 'Result', score: 0.9 }],
            }));

            await backend.hybridQuery('vh:chat:abc123', 'search', 5, defaultSettings, {
                vectorWeight: 0.6,
                textWeight: 0.4,
            });

            const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(callBody.filters.type).toBe('chat');
            expect(callBody.hybrid).toBe(true);
            expect(callBody.hybridOptions.vectorWeight).toBe(0.6);
        });
    });
});

// =============================================================================
// CROSS-BACKEND CONSISTENCY TESTS
// =============================================================================

describe('Cross-Backend Consistency', () => {
    let fetchMock;

    beforeEach(() => {
        fetchMock = vi.fn();
        global.fetch = fetchMock;
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('all backends should implement VectorBackend interface methods', () => {
        const backends = [
            new StandardBackend(),
            new LanceDBBackend(),
            new QdrantBackend(),
            new MilvusBackend(),
        ];

        const requiredMethods = [
            'initialize',
            'healthCheck',
            'getSavedHashes',
            'insertVectorItems',
            'deleteVectorItems',
            'queryCollection',
            'queryMultipleCollections',
            'purgeVectorIndex',
            'purgeFileVectorIndex',
            'purgeAllVectorIndexes',
            'supportsHybridSearch',
            'hybridQuery',
        ];

        for (const backend of backends) {
            for (const method of requiredMethods) {
                expect(typeof backend[method]).toBe('function');
            }
        }
    });

    it('all backends should return consistent query result format', async () => {
        const backends = [
            new StandardBackend(),
            new LanceDBBackend(),
            new QdrantBackend(),
            new MilvusBackend(),
        ];

        // Standard backend returns slightly different format from native API
        const mockResponses = {
            StandardBackend: { hashes: [12345], metadata: [{ text: 'Test', score: 0.9 }] },
            LanceDBBackend: { results: [{ hash: 12345, text: 'Test', score: 0.9, metadata: {} }] },
            QdrantBackend: { results: [{ hash: 12345, text: 'Test', score: 0.9, metadata: {} }] },
            MilvusBackend: { results: [{ hash: 12345, text: 'Test', score: 0.9, metadata: {} }] },
        };

        for (const backend of backends) {
            const backendName = backend.constructor.name;
            fetchMock.mockResolvedValueOnce(mockFetchResponse(mockResponses[backendName]));

            const result = await backend.queryCollection('test', 'search', 5, defaultSettings);

            expect(result).toHaveProperty('hashes');
            expect(result).toHaveProperty('metadata');
            expect(Array.isArray(result.hashes)).toBe(true);
            expect(Array.isArray(result.metadata)).toBe(true);
        }
    });

    it('Qdrant and Milvus should support hybrid search', () => {
        const standardBackend = new StandardBackend();
        const lancedbBackend = new LanceDBBackend();
        const qdrantBackend = new QdrantBackend();
        const milvusBackend = new MilvusBackend();

        expect(standardBackend.supportsHybridSearch()).toBe(false);
        expect(lancedbBackend.supportsHybridSearch()).toBe(false);
        expect(qdrantBackend.supportsHybridSearch()).toBe(true);
        expect(milvusBackend.supportsHybridSearch()).toBe(true);
    });
});

// VH-143: LanceDB and Milvus did not send the provider's own settings, so with
// llama.cpp (or Ollama, vLLM) at another address inserts went to localhost.
describe('embedding provider settings on LanceDB and Milvus (VH-143)', () => {
    let fetchMock;
    beforeEach(() => {
        fetchMock = vi.fn(async () => mockFetchResponse({ results: [], success: true }));
        global.fetch = fetchMock;
    });
    afterEach(() => vi.restoreAllMocks());

    const settings = { ...defaultSettings, source: 'llamacpp', use_alt_endpoint: true, alt_endpoint_url: 'http://10.0.0.5:8081', llamacpp_max_tokens: 1024 };
    const itemsWithoutVectors = [{ hash: 1, text: 'One', index: 0 }];

    it.each([
        ['LanceDB', () => new LanceDBBackend(), 'test-collection'],
        ['Milvus', () => new MilvusBackend(), 'vh:chat:abc123'],
    ])('%s sends the llama.cpp address and batch size with inserts and searches', async (_name, make, id) => {
        const backend = make();
        await backend.insertVectorItems(id, itemsWithoutVectors, settings);
        await backend.queryCollection(id, 'question', 5, settings);
        const bodies = fetchMock.mock.calls
            .filter(([url]) => /chunks\/(insert|query)/.test(url))
            .map(([, init]) => JSON.parse(init.body));
        expect(bodies.length).toBeGreaterThanOrEqual(2);
        for (const body of bodies) {
            expect(body.apiUrl).toBe('http://10.0.0.5:8081');
            expect(body.maxTokensPerText).toBe(1024);
        }
    });
});

// VH-142: "Max tokens per text" for llama.cpp (the server's -ub). A value the
// server cannot use must fall back to the default, never reach the plugin.
describe('llama.cpp max tokens per text (VH-142)', () => {
    it.each([
        [undefined, LLAMACPP_DEFAULT_MAX_TOKENS],
        [2048, 2048],
        ['512', 512],
        [16, 16],
        [8, LLAMACPP_DEFAULT_MAX_TOKENS],
        [1.5, LLAMACPP_DEFAULT_MAX_TOKENS],
        [-1, LLAMACPP_DEFAULT_MAX_TOKENS],
        ['abc', LLAMACPP_DEFAULT_MAX_TOKENS],
    ])('setting %p gives %i', (value, expected) => {
        expect(llamaCppMaxTokens({ llamacpp_max_tokens: value })).toBe(expected);
    });
});
