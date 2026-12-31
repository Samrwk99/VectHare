/**
 * VH-149: sends one insert to the Similharity plugin and follows it.
 *
 * The plugin saves an insert in small steps and can say how far it is and end
 * early (its insert-jobs.js). This side reports only chunks the plugin has
 * confirmed as saved, asks it to end when the caller wants to stop, gives up
 * only when nothing moves (not when a batch merely takes long), and finds out
 * what was saved when the answer itself gets lost.
 *
 * With a plugin that has no insert jobs, this is a plain request as before.
 */
import { getRequestHeaders } from '../../../../../script.js';
import { readPluginCapabilities } from '../core/plugin-health.js';
import { vhLog } from '../utils/log.js';

const ROUTE = '/api/plugins/similharity';
const TICK_MS = 250;
const POLL_MS = 1000;
/** No text embedded and nothing saved for this long: the embedding server is stuck. */
export const NO_PROGRESS_LIMIT_MS = 120 * 1000;
/** After Stop: how long the text in progress may take before we stop waiting for it. */
export const STOP_GRACE_MS = 15 * 1000;
/** After a dropped connection: how long SillyTavern may stay unreachable. */
export const RECONNECT_LIMIT_MS = 10 * 1000;
const limits = { noProgress: NO_PROGRESS_LIMIT_MS, stopGrace: STOP_GRACE_MS, reconnect: RECONNECT_LIMIT_MS, poll: POLL_MS };
/** For tests only. */
export function setInsertJobLimits(changes) { Object.assign(limits, changes); }

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function insertJobsSupported() {
    try { return (await readPluginCapabilities()).insertJobs === 1; }
    catch { return false; }
}

async function ask(action, body, signal = null) {
    const response = await fetch(`${ROUTE}/insert-jobs/${action}`, {
        method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body),
        // One lost poll must not hold up the loop that watches the insert.
        signal: signal ?? (typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(action === 'settle' ? 30000 : 8000) : undefined),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
}

/** The embedding server neither answers nor fails. */
export class NoProgressError extends Error {
    constructor(seconds) {
        super(`The embedding server made no progress for ${seconds} seconds`);
        this.name = 'NoProgressError';
        this.code = 'VH_NO_PROGRESS';
    }
}

/** SillyTavern cannot be reached (closed, restarted, network gone). Nothing more can be saved now. */
export class ConnectionLostError extends Error {
    constructor(message, stored = []) {
        super(message);
        this.name = 'ConnectionLostError';
        this.code = 'VH_CONNECTION_LOST';
        this.stored = stored;
    }
}

/** Shaped like a fetch Response, from the job's own record of how it ended. */
function answerFromStatus(status) {
    const failed = status.state === 'failed';
    const body = failed
        ? { error: status.error || 'Insert failed', stored: status.storedHashes, saves: status.saves, failedHash: status.failedHash,
            ...(status.storage ? { storage: status.storage } : {}) }
        : { success: true, inserted: status.storedHashes.length, total: status.total, stored: status.storedHashes, saves: status.saves,
            cancelled: status.state === 'cancelled', ...(status.storage ? { storage: status.storage } : {}) };
    return new Response(JSON.stringify(body), { status: failed ? 500 : 200,
        statusText: failed ? 'Internal Server Error' : 'OK', headers: { 'Content-Type': 'application/json' } });
}

/** The connection dropped: the plugin ends the job at once; learn what it saved. */
async function recoverLostAnswer(operationId, cause) {
    let unreachableSince = Date.now();
    const until = Date.now() + limits.noProgress;
    while (Date.now() < until) {
        try {
            const status = await ask('status', { operationId });
            unreachableSince = Date.now();
            if (!status.known) break; // SillyTavern was restarted: a retry asks the store what it holds
            if (status.finished) return answerFromStatus(status);
        } catch {
            if (Date.now() - unreachableSince > limits.reconnect) {
                throw new ConnectionLostError(`The connection to SillyTavern was lost (${cause?.message || cause})`);
            }
        }
        await sleep(limits.poll);
    }
    throw cause;
}

/**
 * @param {object} body Body for /chunks/insert
 * @param {object|null} control
 * @param {string} control.logicalId The collection's own id (inside a shared store)
 * @param {() => boolean} [control.shouldStop] Asked often; true ends the insert early, keeping what is done
 * @param {(saved: number, total: number, embedded: number) => void} [control.onProgress]
 * @param {(count: number, storedInThisInsert: number) => void} [control.onSave] Once for every save, in order
 * @param {(storage: object) => void} [control.onStorage] The store the plugin chose, as soon as it is known
 * @param {object|null} [control.initialConfig] Settings to save with the first chunks
 * @param {boolean} [control.retry] A retry: leave out what is already stored
 * @returns {Promise<Response>}
 */
export async function requestInsert(body, control = null) {
    const send = extra => fetch(`${ROUTE}/chunks/insert`, {
        method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ ...body, ...extra }),
    });
    if (!control || !await insertJobsSupported()) return await send({});

    // Every save is reported once: while the insert runs, the last ones from its answer.
    let savesReported = 0, savedSoFar = 0, storageReported = false;
    const reportSaves = (saves, storage) => {
        if (!storageReported && typeof storage?.physical === 'string') {
            storageReported = true;
            control.onStorage?.(storage);
        }
        for (const count of (Array.isArray(saves) ? saves : []).slice(savesReported)) {
            savesReported++;
            savedSoFar += count;
            control.onSave?.(count, savedSoFar);
        }
    };
    const reportAnswer = async response => {
        const answer = await response.clone().json().catch(() => null);
        // (A plugin that does not list its saves: what it stored counts as one.)
        reportSaves(answer?.saves ?? (answer?.stored?.length ? [answer.stored.length] : []), answer?.storage);
        return response;
    };
    const operationId = crypto.randomUUID?.() ?? `op_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    let outcome = null;
    // (A page in the background gets its timers late; the answer itself does not.)
    const answered = send({
        operationId, logicalCollectionId: control.logicalId,
        ...(control.initialConfig ? { initialConfig: control.initialConfig } : {}),
        ...(control.retry ? { skipStored: true } : {}),
    }).then(response => { outcome = { response }; }, error => { outcome = { error }; });

    let stopAskedAt = 0, lastPoll = Date.now(), lastSeen = Date.now(), reported = '';
    const stopJob = async () => { try { await ask('cancel', { operationId }); } catch { /* the closed connection ends it too */ } };
    while (!outcome) {
        await Promise.race([answered, sleep(TICK_MS)]);
        if (outcome) break;
        if (!stopAskedAt && control.shouldStop?.()) {
            stopAskedAt = Date.now();
            await stopJob();
            continue;
        }
        if (Date.now() - lastPoll < limits.poll) continue;
        lastPoll = Date.now();
        let status = null;
        try { status = await ask('status', { operationId }); } catch { /* counted below */ }
        if (outcome) break;
        if (status?.known) {
            lastSeen = Date.now();
            reportSaves(status.saves, status.storage);
            const now = `${status.stored}/${status.embedded}`;
            if (now !== reported) {
                reported = now;
                control.onProgress?.(status.stored, status.total, status.embedded);
            }
        }
        const stuck = status?.known ? status.idleMs > limits.noProgress : Date.now() - lastSeen > limits.noProgress;
        const overdue = stopAskedAt && Date.now() - stopAskedAt > limits.stopGrace;
        if (stuck || overdue) {
            markUnsettled(body.backend, control.logicalId);
            if (!stopAskedAt) await stopJob();
            const last = await ask('status', { operationId, hashes: true }).catch(() => null);
            const error = overdue ? new DOMException('Aborted by user (Stop)', 'AbortError')
                : new NoProgressError(Math.round(limits.noProgress / 1000));
            reportSaves(last?.saves, last?.storage);
            error.stored = last?.storedHashes || [];
            throw error;
        }
    }
    if (outcome.error) {
        vhLog(`VectHare: insert answer lost (${outcome.error.message}); asking the plugin what was saved`);
        return await reportAnswer(await recoverLostAnswer(operationId, outcome.error));
    }
    return await reportAnswer(outcome.response);
}

/** Hashes an insert's answer names as saved; null when it does not say (older plugin). */
export function storedFrom(result) {
    return Array.isArray(result?.stored) ? result.stored : null;
}

/** Reads a failed insert's answer: { text, stored, failedHash, storage }. */
export async function readInsertFailure(response) {
    const text = await response.text().catch(() => 'No response body');
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* not the plugin's own answer */ }
    // The plugin's own message; the rest of its answer is for the code, not for people.
    return { text: typeof parsed?.error === 'string' ? parsed.error : text, stored: storedFrom(parsed) || [], failedHash: parsed?.failedHash ?? null, storage: parsed?.storage };
}

/** Attaches what a failed insert did save to the error the adapter throws. */
export function insertError(error, failure, response) {
    error.stored = failure.stored;
    error.failedHash = failure.failedHash;
    if (response?.status === 403 && /csrf/i.test(failure.text)) {
        // SillyTavern was restarted: this page's session is no longer accepted.
        return new ConnectionLostError('SillyTavern was restarted. Reload this page, then press Sync Chat to continue', failure.stored);
    }
    return error;
}

/** Whether a request failed because SillyTavern could not be reached (as browsers word it). */
export const isNetworkFailure = error => /failed to fetch|load failed|networkerror when attempting/i.test(String(error?.message || ''));

/** Waits for SillyTavern to answer again. @returns {Promise<boolean>} */
export async function waitForConnection() {
    const until = Date.now() + limits.reconnect;
    do {
        try { if ((await fetch(`${ROUTE}/health`)).ok) return true; } catch { /* not yet */ }
        await sleep(Math.min(500, limits.poll));
    } while (Date.now() < until);
    return false;
}

// ---------------------------------------------------------------------------
// Abandoned inserts (a closed page, a Stop that did not wait) may still save the
// text they were on. Before a run reads what is stored, it waits for them.
// ---------------------------------------------------------------------------
const settled = new Set();
const settleKey = (backend, id) => `${backend === 'vectra' ? 'standard' : backend || 'standard'}\u0000${id}`;
function markUnsettled(backend, id) { settled.delete(settleKey(backend, id)); }

/**
 * Once per collection and page, and again after an insert that was abandoned.
 * @param {object} [options]
 * @param {boolean} [options.leased] The caller holds the collection's lease: an insert
 *   still running there belongs to a page that is gone, and is ended.
 */
export async function settleInserts(collectionId, settings, signal = null, { leased = false } = {}) {
    const key = settleKey(settings?.vector_backend, collectionId);
    if (!collectionId || settled.has(key) || !await insertJobsSupported()) return;
    try {
        const left = await ask('settle', { backend: settings?.vector_backend || 'standard', collectionId,
            ...(leased ? { takeOver: true } : {}) }, signal);
        if (left.abandoned) console.warn(`VectHare: an interrupted insert into ${collectionId} is still waiting for the embedding server`);
        else if (!left.running) settled.add(key);
    } catch (error) {
        console.debug('VectHare: could not check for interrupted inserts:', error.message);
    }
}
