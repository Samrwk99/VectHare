/**
 * Backend Manager Unit Tests
 * Tests for metrics tracking and utility functions
 *
 * Note: Tests that require mocking backend classes are limited due to ESM module
 * constraints. The focus here is on the metrics tracking functionality which
 * doesn't require mocking backend implementations.
 *
 * @vitest-environment jsdom
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock script.js to avoid browser-specific imports
vi.mock('../../../../../script.js', () => ({
    getRequestHeaders: vi.fn(() => ({
        'Content-Type': 'application/json',
    })),
}));

// Mock extension_settings
vi.mock('../../../../extensions.js', () => ({
    extension_settings: {
        vecthare: {
            vector_backend: 'standard',
        },
    },
}));

// Mock textgen-settings.js
vi.mock('../../../../textgen-settings.js', () => ({
    textgen_types: {},
    textgenerationwebui_settings: {
        server_urls: {},
    },
}));

// Mock openai.js
vi.mock('../../../../openai.js', () => ({
    oai_settings: {},
}));

// Mock secrets.js
vi.mock('../../../../secrets.js', () => ({
    secret_state: {},
}));

// Mock providers.js
vi.mock('../core/providers.js', () => ({
    getModelField: vi.fn(() => null),
}));

// Mock constants.js
vi.mock('../core/constants.js', () => ({
    VECTOR_LIST_LIMIT: 10000,
}));

// Import the module under test - only the functions we can test without backend mocks
import {
    resetBackendHealth,
    invalidateBackendHealth,
    isBackendAvailable,
    getAvailableBackends,
    recordQuery,
    recordInsert,
    recordDelete,
    recordError,
    recordHealthCheck,
    getBackendMetrics,
} from '../backends/backend-manager.js';

// =============================================================================
// BACKEND MANAGER TESTS
// =============================================================================

describe('Backend Manager', () => {
    beforeEach(() => {
        // Reset all mocks
        vi.clearAllMocks();
        // Reset backend health between tests
        resetBackendHealth();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('getAvailableBackends', () => {
        it('should return all registered backends', () => {
            const backends = getAvailableBackends();

            expect(backends).toContain('standard');
            expect(backends).toContain('lancedb');
            expect(backends).toContain('qdrant');
            expect(backends).toContain('milvus');
            expect(backends).toHaveLength(4);
        });
    });

    // A Standard backend comes up healthy when SillyTavern's vector route
    // exists; every fetch is counted so a re-check can be seen.
    describe('health cache', () => {
        let fetchCalls;
        beforeEach(() => {
            fetchCalls = 0;
            resetBackendHealth();
            vi.stubGlobal('fetch', vi.fn(async () => { fetchCalls++; return new Response('{}', { status: 400 }); }));
        });
        afterEach(() => {
            vi.unstubAllGlobals();
            resetBackendHealth();
        });

        it('keeps a healthy backend without asking the server again', async () => {
            expect(await isBackendAvailable('standard', {})).toBe(true);
            const after = fetchCalls;
            expect(await isBackendAvailable('standard', {})).toBe(true);
            expect(fetchCalls).toBe(after);
        });

        it('stays healthy after a refused request (HTTP 4xx, validation): the operation failed, not the backend (VH-101)', async () => {
            await isBackendAvailable('standard', {});
            invalidateBackendHealth('standard', Object.assign(new Error('Bad request'), { status: 400 }));
            invalidateBackendHealth('standard', 'Original configuration missing (not verified)');
            expect(await isBackendAvailable('standard', {})).toBe(true);
        });

        it.each([
            ['a network failure', new TypeError('Failed to fetch')],
            ['a server error status', Object.assign(new Error('boom'), { status: 503 })],
            ['a timeout', new Error('Request timed out')],
            ['no error given', null],
        ])('is marked unavailable after %s', async (_label, error) => {
            await isBackendAvailable('standard', {});
            invalidateBackendHealth('standard', error);
            expect(await isBackendAvailable('standard', {})).toBe(false);
        });

        it('checks again after a reset, also when reset by its alias "vectra"', async () => {
            await isBackendAvailable('standard', {});
            invalidateBackendHealth('standard', new TypeError('Failed to fetch'));
            expect(await isBackendAvailable('standard', {})).toBe(false);
            resetBackendHealth('vectra');
            const before = fetchCalls;
            expect(await isBackendAvailable('standard', {})).toBe(true);
            expect(fetchCalls).toBeGreaterThan(before);
        });

        it('reports a backend whose route is missing (HTTP 404) as unavailable', async () => {
            vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
            expect(await isBackendAvailable('standard', {})).toBe(false);
        });
    });
});

// =============================================================================
// METRICS TRACKING TESTS
// =============================================================================

describe('Backend Metrics Tracking', () => {
    // Note: Metrics state persists across tests in the same run,
    // so we test incremental changes rather than absolute values

    beforeEach(() => {
        // Reset backend health between tests
        resetBackendHealth();
    });

    describe('recordQuery', () => {
        it('should increment query count', () => {
            const beforeMetrics = getBackendMetrics();
            const beforeQueries = beforeMetrics.totalQueries;

            recordQuery('standard', 50);
            recordQuery('standard', 100);
            recordQuery('standard', 75);

            const afterMetrics = getBackendMetrics();
            expect(afterMetrics.totalQueries).toBe(beforeQueries + 3);
        });

        it('should track latency statistics', () => {
            // Use a unique backend name to get fresh metrics
            recordQuery('qdrant', 50);
            recordQuery('qdrant', 100);

            const metrics = getBackendMetrics();
            const qdrantMetrics = metrics.backends.find(b => b.name === 'qdrant');

            expect(qdrantMetrics).toBeDefined();
            expect(qdrantMetrics.avgLatency).toBeGreaterThan(0);
            expect(qdrantMetrics.minLatency).toBeLessThanOrEqual(50);
            expect(qdrantMetrics.maxLatency).toBeGreaterThanOrEqual(100);
        });

        it('should normalize vectra to standard', () => {
            const beforeMetrics = getBackendMetrics();
            const standardBefore = beforeMetrics.backends.find(b => b.name === 'standard');
            const queriesBefore = standardBefore?.queries || 0;

            recordQuery('vectra', 50);

            const afterMetrics = getBackendMetrics();
            const standardAfter = afterMetrics.backends.find(b => b.name === 'standard');

            expect(standardAfter.queries).toBe(queriesBefore + 1);
        });
    });

    describe('recordInsert', () => {
        it('should increment insert count', () => {
            const beforeMetrics = getBackendMetrics();
            const beforeInserts = beforeMetrics.totalInserts;

            recordInsert('standard', 10);
            recordInsert('standard', 5);

            const afterMetrics = getBackendMetrics();
            expect(afterMetrics.totalInserts).toBe(beforeInserts + 15);
        });

        it('should default to count of 1', () => {
            const beforeMetrics = getBackendMetrics();
            const beforeInserts = beforeMetrics.totalInserts;

            recordInsert('standard');

            const afterMetrics = getBackendMetrics();
            expect(afterMetrics.totalInserts).toBe(beforeInserts + 1);
        });
    });

    describe('recordDelete', () => {
        it('should increment delete count', () => {
            recordDelete('milvus', 5);
            recordDelete('milvus', 3);

            const metrics = getBackendMetrics();
            const milvusMetrics = metrics.backends.find(b => b.name === 'milvus');

            expect(milvusMetrics).toBeDefined();
            expect(milvusMetrics.deletes).toBeGreaterThanOrEqual(8);
        });
    });

    describe('recordError', () => {
        it('should record error with message', () => {
            const error = new Error('Connection failed');
            recordError('lancedb', error);

            const metrics = getBackendMetrics();
            const lanceMetrics = metrics.backends.find(b => b.name === 'lancedb');

            expect(lanceMetrics).toBeDefined();
            expect(lanceMetrics.errors).toBeGreaterThanOrEqual(1);
            expect(lanceMetrics.lastError.message).toBe('Connection failed');
            expect(lanceMetrics.lastError.timestamp).toBeDefined();
        });

        it('should record string errors', () => {
            recordError('qdrant', 'Something went wrong');

            const metrics = getBackendMetrics();
            const qdrantMetrics = metrics.backends.find(b => b.name === 'qdrant');

            expect(qdrantMetrics.lastError.message).toBe('Something went wrong');
        });

        it('should track global last error', () => {
            recordError('standard', 'First error');
            recordError('lancedb', 'Second error');

            const metrics = getBackendMetrics();
            expect(metrics.lastError.message).toBe('Second error');
        });
    });

    describe('recordHealthCheck', () => {
        it('should record health check results', () => {
            const beforeMetrics = getBackendMetrics();
            const milvusBefore = beforeMetrics.backends.find(b => b.name === 'milvus');
            const passedBefore = milvusBefore?.healthChecksPassed || 0;
            const failedBefore = milvusBefore?.healthChecksFailed || 0;

            recordHealthCheck('milvus', true);
            recordHealthCheck('milvus', true);
            recordHealthCheck('milvus', false);

            const afterMetrics = getBackendMetrics();
            const milvusAfter = afterMetrics.backends.find(b => b.name === 'milvus');

            expect(milvusAfter.healthChecksPassed).toBe(passedBefore + 2);
            expect(milvusAfter.healthChecksFailed).toBe(failedBefore + 1);
            expect(milvusAfter.lastHealthCheck).toBeDefined();
        });
    });

    describe('getBackendMetrics', () => {
        it('should return complete metrics object', () => {
            const metrics = getBackendMetrics();

            expect(metrics).toHaveProperty('uptime');
            expect(metrics).toHaveProperty('uptimeFormatted');
            expect(metrics).toHaveProperty('totalQueries');
            expect(metrics).toHaveProperty('totalInserts');
            expect(metrics).toHaveProperty('totalErrors');
            expect(metrics).toHaveProperty('lastError');
            expect(metrics).toHaveProperty('backends');
            expect(metrics).toHaveProperty('activeBackends');
        });

        it('should format uptime correctly', () => {
            const metrics = getBackendMetrics();
            expect(metrics.uptimeFormatted).toMatch(/^\d+[hms]/);
        });

        it('should list active backends as array', () => {
            const metrics = getBackendMetrics();
            expect(Array.isArray(metrics.activeBackends)).toBe(true);
        });

        it('should return backends array with metrics data', () => {
            // Record some activity to ensure there's data
            recordQuery('standard', 100);

            const metrics = getBackendMetrics();
            expect(Array.isArray(metrics.backends)).toBe(true);

            const standardMetrics = metrics.backends.find(b => b.name === 'standard');
            if (standardMetrics) {
                expect(standardMetrics).toHaveProperty('queries');
                expect(standardMetrics).toHaveProperty('inserts');
                expect(standardMetrics).toHaveProperty('deletes');
                expect(standardMetrics).toHaveProperty('errors');
                expect(standardMetrics).toHaveProperty('avgLatency');
            }
        });
    });
});

