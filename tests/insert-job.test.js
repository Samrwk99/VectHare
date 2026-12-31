/**
 * VH-149: one insert as the extension sees it. The plugin is a small stand-in
 * that keeps the same promises as its insert-jobs.js (saves in steps, answers
 * status and cancel, remembers how a job ended).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { requestInsert, setInsertJobLimits, settleInserts, readInsertFailure, insertError, isNetworkFailure } from '../backends/insert-job.js';
import { resetPluginCapabilitiesCache } from '../core/plugin-health.js';
import { extension_settings } from './stubs/extensions.js';
import { insertVectorItems, liveInsertBatchSize } from '../core/core-vector-api.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const items = (n, from = 1) => Array.from({ length: n }, (_, i) => ({ hash: from + i, text: `text ${from + i}`, index: i, metadata: {} }));

let plugin;
function startPlugin({ jobs = true, msPerText = 300 } = {}) {
    plugin = { jobs, msPerText, inserts: [], stored: new Set(), cancels: 0, settles: [], job: null, refuse: null, hang: false,
        dropAnswer: false, down: false, embedded: [] };
    const mine = plugin; // a request left over from an earlier test stays with its own plugin
    global.fetch = vi.fn(async (url, options = {}) => {
        if (mine.down) throw new TypeError('Failed to fetch');
        const body = options.body ? JSON.parse(options.body) : {};
        if (url.endsWith('/health')) return json({ protocol: 1, version: 'x', capabilities: mine.jobs ? { insertJobs: 1 } : {} });
        if (url.endsWith('/insert-jobs/status')) {
            const job = mine.job;
            if (!job || job.id !== body.operationId) return json({ success: true, known: false });
            return json({ success: true, known: true, state: job.state, total: job.total, embedded: job.stored.length, stored: job.stored.length, saves: job.saves,
                idleMs: job.finished ? 0 : Date.now() - job.movedAt,
                ...(body.hashes || job.finished ? { storedHashes: [...job.stored] } : {}), ...(job.finished ? { finished: true, error: job.error } : {}) });
        }
        if (url.endsWith('/insert-jobs/cancel')) { mine.cancels++; if (mine.job) mine.job.cancelled = true; return json({ success: true }); }
        if (url.endsWith('/insert-jobs/settle')) { mine.settles.push(body); return json({ success: true, running: 0, abandoned: 0 }); }
        if (url.endsWith('/chunks/insert')) {
            mine.inserts.push(body);
            const job = mine.job = { id: body.operationId, total: body.items.length, stored: [], saves: [], state: 'running', movedAt: Date.now() };
            for (const item of body.items) {
                if (job.cancelled) break;
                if (body.skipStored && mine.stored.has(item.hash)) { job.stored.push(item.hash); continue; }
                while (mine.hang) await sleep(20);
                await sleep(mine.msPerText);
                if (mine.refuse === item.hash) {
                    Object.assign(job, { finished: true, state: 'failed', error: 'input refused' });
                    return json({ error: 'input refused', stored: job.stored, failedHash: item.hash }, 500);
                }
                mine.embedded.push(item.hash); mine.stored.add(item.hash); job.stored.push(item.hash); job.saves.push(1); job.movedAt = Date.now();
            }
            Object.assign(job, { finished: true, state: job.stored.length < job.total ? 'cancelled' : 'done' });
            if (mine.dropAnswer) { mine.dropAnswer = false; throw new TypeError('Failed to fetch'); }
            return json({ success: true, inserted: job.stored.length, total: job.total, ...(mine.jobs ? { stored: job.stored, saves: job.saves, cancelled: job.state === 'cancelled' } : {}) });
        }
        return json({ success: true, healthy: true, items: [] });
    });
}

beforeEach(() => {
    resetPluginCapabilitiesCache();
    setInsertJobLimits({ noProgress: 120000, stopGrace: 15000, reconnect: 600, poll: 300 });
    extension_settings.vecthare = {};
    startPlugin();
});
afterEach(() => { plugin.hang = false; vi.restoreAllMocks(); });

const body = n => ({ backend: 'qdrant', collectionId: 'vecthare_chat_a', items: items(n) });

describe('requestInsert', () => {
    it('sends a plain request, with nothing new in it, to a plugin without insert jobs', async () => {
        startPlugin({ jobs: false, msPerText: 0 });
        const response = await requestInsert(body(2), { logicalId: 'vecthare_chat_a', initialConfig: { a: 1 } });
        expect(response.ok).toBe(true);
        expect(Object.keys(plugin.inserts[0]).sort()).toEqual(['backend', 'collectionId', 'items']);
    });

    it('reports every save exactly once, also the ones only the answer tells of', async () => {
        for (const dropAnswer of [false, true]) {
            startPlugin({ msPerText: 170 });
            plugin.dropAnswer = dropAnswer;
            const saves = [], during = [];
            await requestInsert(body(6), { logicalId: 'a', onSave: count => { saves.push(count); during.push(!plugin.job.finished); } });
            expect(saves).toEqual([1, 1, 1, 1, 1, 1]);
            expect(during[0]).toBe(true); // not all at the end
        }
    });

    it('reports what the plugin has saved while the batch is still running', async () => {
        const seen = [];
        await requestInsert(body(5), { logicalId: 'a', onProgress: saved => seen.push([saved, plugin.stored.size]) });
        expect(seen.length).toBeGreaterThan(1);
        expect(seen.every(([reported, stored]) => reported <= stored)).toBe(true);
        expect(seen[0][0]).toBeLessThan(5);
    });

    it('ends early when asked, and the answer names what was saved', async () => {
        let stop = false;
        setTimeout(() => { stop = true; }, 700);
        const answer = await (await requestInsert(body(20), { logicalId: 'a', shouldStop: () => stop })).json();
        expect(plugin.cancels).toBe(1);
        expect(answer.cancelled).toBe(true);
        expect(answer.stored).toEqual([...plugin.stored]);
        expect(answer.stored.length).toBeGreaterThan(0);
        expect(answer.stored.length).toBeLessThan(8);
    });

    it('learns the outcome from the plugin when the answer got lost', async () => {
        plugin.dropAnswer = true;
        const response = await requestInsert(body(3), { logicalId: 'a' });
        expect((await response.json()).stored).toEqual([1, 2, 3]);
        expect(plugin.inserts).toHaveLength(1);
    });

    it('says the connection is lost when SillyTavern does not come back', async () => {
        plugin.dropAnswer = true;
        const pending = requestInsert(body(3), { logicalId: 'a' });
        pending.catch(() => {});
        setTimeout(() => { plugin.down = true; }, 700);
        await expect(pending).rejects.toMatchObject({ code: 'VH_CONNECTION_LOST' });
    });

    it('gives up on a stuck embedding server, not on a batch that merely takes long', async () => {
        setInsertJobLimits({ noProgress: 700 });
        expect((await requestInsert(body(6), { logicalId: 'a' })).ok).toBe(true); // 1.8 s, always moving
        startPlugin();
        setTimeout(() => { plugin.hang = true; }, 500);
        await expect(requestInsert(body(6), { logicalId: 'a' })).rejects.toMatchObject({ code: 'VH_NO_PROGRESS', stored: [1, 2] });
    });
});

describe('reading a failed insert', () => {
    it('shows people the plugin\'s message only, and keeps the rest for the code', async () => {
        const failure = await readInsertFailure(json({ error: 'input refused', stored: [1, 2], failedHash: 3 }, 500));
        expect(failure).toMatchObject({ text: 'input refused', stored: [1, 2], failedHash: 3 });
        expect(insertError(new Error('x'), failure)).toMatchObject({ stored: [1, 2], failedHash: 3 });
    });

    it('recognises a restarted SillyTavern by its refused session', async () => {
        const response = new Response('ForbiddenError: invalid csrf token', { status: 403 });
        const failure = await readInsertFailure(response);
        expect(insertError(new Error('x'), failure, response)).toMatchObject({ code: 'VH_CONNECTION_LOST' });
        const other = new Response('This collection belongs to another user', { status: 403 });
        expect(insertError(new Error('x'), await readInsertFailure(other), other).code).toBeUndefined();
    });

    it('knows the browsers\' words for a failed request, and nothing else', () => {
        for (const text of ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.']) expect(isNetworkFailure(new Error(text))).toBe(true);
        expect(isNetworkFailure(new Error('Failed to generate embedding'))).toBe(false);
    });
});

describe('settleInserts', () => {
    it('asks once per collection, and again after an insert was given up on', async () => {
        const settings = { vector_backend: 'qdrant' };
        await settleInserts('vecthare_chat_s', settings);
        await settleInserts('vecthare_chat_s', settings);
        expect(plugin.settles).toHaveLength(1);
        setInsertJobLimits({ noProgress: 400 });
        plugin.hang = true;
        await requestInsert({ ...body(1) }, { logicalId: 'vecthare_chat_s' }).catch(() => {});
        await settleInserts('vecthare_chat_s', settings, null, { leased: true });
        expect(plugin.settles).toHaveLength(2);
        expect(plugin.settles[1].takeOver).toBe(true);
    });
});

describe('insertVectorItems', () => {
    // LanceDB: the adapter with nothing between it and the request.
    const settings = { vector_backend: 'lancedb', source: 'ollama', ollama_model: 'm', use_alt_endpoint: true, alt_endpoint_url: 'http://x', insert_batch_size: 4 };
    const id = 'vecthare_chat_i';

    it('embeds nothing twice when it has to try again', async () => {
        plugin.dropAnswer = true;
        const original = global.fetch;
        // The plugin was restarted meanwhile: it does not know the job any more.
        global.fetch = vi.fn((url, options) => (url.endsWith('/status') && !plugin.dropAnswer ? Promise.resolve(json({ success: true, known: false })) : original(url, options)));
        const result = await insertVectorItems(id, items(3), settings);
        expect(result).toEqual({ stored: ['1', '2', '3'], skipped: [], cancelled: false });
        expect(plugin.inserts.map(x => x.skipStored)).toEqual([undefined, true]);
        expect(plugin.embedded).toEqual([1, 2, 3]);
    });

    it('an error says what was saved before it and which text was refused', async () => {
        plugin.refuse = 6; // in the second batch
        await expect(insertVectorItems(id, items(8), settings)).rejects.toMatchObject({ stored: ['1', '2', '3', '4', '5'], failedHash: 6 });
    });

    it('a changed batch size applies to the next batch', async () => {
        plugin.msPerText = 60;
        extension_settings.vecthare = { insert_batch_size: 4 };
        const run = insertVectorItems(id, items(9), settings);
        await sleep(100);
        extension_settings.vecthare.insert_batch_size = 2;
        await run;
        expect(plugin.inserts.map(x => x.items.length)).toEqual([4, 2, 2, 1]);
    });

    it('a run\'s own batch size holds until the user changes the setting', () => {
        extension_settings.vecthare = { insert_batch_size: 50 };
        const size = liveInsertBatchSize({ insert_batch_size: 7 });
        expect(size()).toBe(7);
        extension_settings.vecthare.insert_batch_size = 20;
        expect(size()).toBe(20);
    });

    it('sends a new collection\'s settings along with its first chunks', async () => {
        const initialConfig = { schemaVersion: 1, storage: { backend: 'lancedb' }, embedding: { provider: 'ollama' } };
        await insertVectorItems(id, items(1), settings, null, null, { initialConfig });
        expect(plugin.inserts[0].initialConfig).toMatchObject({ backend: 'lancedb', collectionId: id, source: 'ollama', model: 'm', snapshot: initialConfig });
    });

    it('a stopped insert without its own stop check ends in an abort that names what was saved', async () => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 700);
        await expect(insertVectorItems(id, items(4), settings, null, controller.signal)).rejects.toMatchObject({ name: 'AbortError', stored: expect.arrayContaining(['1']) });
    });
});
