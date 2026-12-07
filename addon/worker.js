importScripts('sites.js', 'model-core.js');
const SITES = globalThis.tokenSightSites;
const CAPTURE_FILES = ['sites.js', 'profiles.js', 'capture-core.js', 'forecast.js', 'capture.js'];
const WEB_MODEL = 'tokenSightBrowserModel';
const AUTO_SCRIPT = 'tokensight-automatic';
const LOOPBACK = 'http://127.0.0.1/*';
const ENDPOINT = 'http://127.0.0.1:8765/v1/events';
const STATE_KEY = 'tokenSightState';
const ALARM = 'tokensight-delivery';
const empty = () => ({sessions: {}, queue: [], last: null, key: '', delivery: 'local'});
let updates = Promise.resolve();
let delivery;
let nextAttempt = 0;
let registrations = Promise.resolve();
let queuedModel;

async function state() {
    return (await chrome.storage.local.get(STATE_KEY))[STATE_KEY] ?? empty();
}

function update(change) {
    const task = updates.then(async () => {
        const data = await state();
        const result = change(data);
        await chrome.storage.local.set({[STATE_KEY]: data});
        return result;
    });
    updates = task.catch(() => {});
    return task;
}

function add(data, session, event) {
    data.queue.push({
        data: {schema_version: 1, session_id: session.id, event_id: crypto.randomUUID(), ...event},
        rejected: false,
    });
}

function badge(tabId, recording) {
    void chrome.action.setBadgeText({tabId, text: recording ? 'REC' : ''}).catch(() => {});
    if (recording) void chrome.action.setBadgeBackgroundColor({tabId, color: '#8f2634'}).catch(() => {});
}

function closeSession(tabId, reason, expectedId) {
    return update(data => {
        const session = data.sessions[tabId];
        if (!session || (expectedId && expectedId !== session.id)) return false;
        const {turn} = session;
        if (turn) {
            const {event_id, ...fields} = turn;
            add(data, session, {...fields, event: 'turn_finished', status: 'incomplete',
                reason: 'session_ended', finished_at: new Date().toISOString(),
                duration_ms: Math.max(0, Date.now() - Date.parse(turn.started_at)),
                first_output_ms: null, output_bytes: null});
            session.turns.incomplete += 1;
        }
        const duration = Math.max(0, Date.now() - session.started);
        add(data, session, {event: 'session_finished', browser: session.browser,
            adapter_version: session.adapter ?? 'chatgpt-dom-1', started_at: new Date(session.started).toISOString(),
            finished_at: new Date().toISOString(), duration_ms: duration, collection_ms: duration,
            setup_ms: 0, stop_reason: reason, turns: session.turns});
        data.last = {duration, turns: session.turns};
        delete data.sessions[tabId];
        return true;
    }).then(closed => {
        if (closed) badge(tabId, false);
        kick();
    });
}

async function start(tabId) {
    const existing = (await state()).sessions[tabId];
    if (existing) return;
    const tab = await chrome.tabs.get(tabId);
    const origin = tab.url ? new URL(tab.url).origin : '';
    if (!SITES[origin]) throw new Error('Abra um dos serviços de IA compatíveis.');
    const [document] = await chrome.scripting.executeScript({
        target: {tabId}, files: CAPTURE_FILES,
    });
    const options = {documentId: document.documentId};
    const probe = await chrome.tabs.sendMessage(tabId, {type: 'capture-probe'}, options);
    if (!probe?.ready) throw new Error('Abra uma conversa com o campo de mensagem visível.');
    const session = await begin(tabId, document.documentId, origin, probe.browser, false);
    if (!session) return;
    try {
        const response = await chrome.tabs.sendMessage(tabId,
            {type: 'capture-start', sessionId: session.id}, options);
        if (!response?.ok) throw new Error('A página mudou. Abra o TokenSight e tente novamente.');
        badge(tabId, true);
    } catch (error) {
        await closeSession(tabId, 'collector_error', session.id);
        throw error;
    }
    kick();
}

function begin(tabId, documentId, origin, browser, automatic) {
    return update(data => {
        const existing = data.sessions[tabId];
        if ((automatic && !data.autoEnabled) || (existing && existing.documentId !== documentId)) return null;
        if (existing) return existing;
        const session = {id: crypto.randomUUID(), started: Date.now(), documentId, origin, browser, automatic,
            adapter: SITES[origin] + '-dom-1', turns: {started: 0, completed: 0, incomplete: 0},
            turn: null, lastEventId: null};
        data.sessions[tabId] = session;
        add(data, session, {event: 'session_started', browser,
            adapter_version: session.adapter, started_at: new Date(session.started).toISOString()});
        return session;
    });
}

async function captureReady(message, sender) {
    if (sender.frameId !== 0 || !sender.tab || !SITES[sender.origin] ||
        !['chrome', 'msedge'].includes(message.browser) ||
        !await chrome.permissions.contains({origins: [sender.origin + '/*']})) return {};
    const old = (await state()).sessions[sender.tab.id];
    if (old && old.documentId !== sender.documentId) await closeSession(sender.tab.id, 'terminated', old.id);
    const session = await begin(sender.tab.id, sender.documentId, sender.origin, message.browser, true);
    if (!session) return {};
    badge(sender.tab.id, true);
    kick();
    return {sessionId: session.id};
}

function syncAutomatic() {
    const task = registrations.then(async () => {
        const data = await state();
        const allowed = new Set((await chrome.permissions.getAll()).origins);
        const matches = Object.keys(SITES).map(origin => origin + '/*').filter(match => allowed.has(match));
        const [registered] = await chrome.scripting.getRegisteredContentScripts({ids: [AUTO_SCRIPT]});
        if (data.autoEnabled && matches.length) {
            const script = {id: AUTO_SCRIPT, matches, js: CAPTURE_FILES, runAt: 'document_idle'};
            if (registered) await chrome.scripting.updateContentScripts([script]);
            else await chrome.scripting.registerContentScripts([script]);
            const tabs = await chrome.tabs.query({url: matches, status: 'complete'});
            await Promise.allSettled(tabs.map(async tab => {
                const [document] = await chrome.scripting.executeScript({target: {tabId: tab.id}, files: CAPTURE_FILES});
                await chrome.tabs.sendMessage(tab.id, {type: 'capture-wake'}, {documentId: document.documentId});
            }));
        } else if (registered) {
            await chrome.scripting.unregisterContentScripts({ids: [AUTO_SCRIPT]});
        }
        for (const [tabId, session] of Object.entries(data.sessions)) {
            if (session.automatic && (!data.autoEnabled || !matches.includes(session.origin + '/*'))) {
                await stop(Number(tabId));
            }
        }
    });
    registrations = task.catch(() => {});
    return task;
}

async function stop(tabId) {
    const session = (await state()).sessions[tabId];
    if (!session) return;
    try {
        await chrome.tabs.sendMessage(tabId, {type: 'capture-stop', sessionId: session.id},
            {documentId: session.documentId});
    } catch {
        // The document may have closed before the last measurement was reported.
    }
    await closeSession(tabId, 'terminated', session.id);
}

async function receive(message, sender) {
    if (sender.frameId !== 0 || !SITES[sender.origin] || !sender.tab) return false;
    const accepted = await update(data => {
        const session = data.sessions[sender.tab.id];
        if (session?.id !== message.sessionId || session.documentId !== sender.documentId ||
            (session.origin ?? 'https://chatgpt.com') !== sender.origin) return false;
        const event = message.event;
        if (session.lastEventId === event.event_id) return true;
        if (event.event === 'turn_started' && !session.turn) {
            session.turn = event;
            session.turns.started += 1;
        } else if (event.event === 'turn_finished' && session.turn?.turn_id === event.turn_id) {
            session.turn = null;
            session.turns[event.status] += 1;
        } else if (event.event === 'heartbeat') {
            Object.assign(event, session.turns, {at: new Date().toISOString(),
                duration_ms: Math.max(0, Date.now() - session.started)});
        } else {
            return true;
        }
        session.lastEventId = event.event_id;
        add(data, session, event);
        return true;
    });
    kick();
    return accepted;
}

async function forecast(message, sender) {
    if (sender.frameId !== 0 || !SITES[sender.origin] || !sender.tab ||
        !Number.isSafeInteger(message.inputBytes) || message.inputBytes < 0) return {};
    const stored = await chrome.storage.local.get([STATE_KEY, WEB_MODEL]);
    const data = stored[STATE_KEY] ?? empty();
    const session = data.sessions[sender.tab.id];
    if (session?.id !== message.sessionId || session.documentId !== sender.documentId ||
        (session.origin ?? 'https://chatgpt.com') !== sender.origin) return {};

    const {analyzeEvents, estimate, fit, MIN_SAMPLES, WEB_TARGET} = globalThis.tokenSightModel;
    const draft = {provider: SITES[sender.origin], model: null, input_bytes: message.inputBytes};
    if (!queuedModel || queuedModel.size !== data.queue.length || Date.now() >= queuedModel.until) {
        const {rows} = analyzeEvents(data.queue.map(item => item.data));
        queuedModel = {size: data.queue.length, until: Date.now() + 5000, model: fit(rows)};
    }
    let prediction = estimate(queuedModel.model, draft);
    const saved = stored[WEB_MODEL]?.model;
    if (saved?.target === WEB_TARGET && saved.groups && saved.bands) {
        const trained = estimate(saved, draft);
        if (trained.sample_count >= prediction.sample_count) prediction = trained;
    }
    return {prediction, minimum: MIN_SAMPLES};
}

async function send() {
    const snapshot = await state();
    if (!snapshot.key || !await chrome.permissions.contains({origins: [LOOPBACK]})) return;
    for (const item of snapshot.queue.filter(item => !item.rejected).slice(0, 20)) {
        if ((await state()).key !== snapshot.key) return;
        let response;
        try {
            response = await fetch(ENDPOINT, {method: 'POST', redirect: 'error',
                headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + snapshot.key},
                body: JSON.stringify(item.data), signal: AbortSignal.timeout(3000)});
        } catch {
            nextAttempt = Date.now() + 15_000;
            await update(data => { data.delivery = 'offline'; });
            return;
        }
        const rejected = [400, 409, 413].includes(response.status);
        if (!response.ok && !rejected) {
            nextAttempt = Date.now() + 15_000;
            await update(data => { data.delivery = response.status === 401 ? 'auth' : 'offline'; });
            return;
        }
        await update(data => {
            const current = data.queue.find(row => row.data.event_id === item.data.event_id);
            if (rejected && current) current.rejected = true;
            else data.queue = data.queue.filter(row => row.data.event_id !== item.data.event_id);
            data.delivery = 'online';
        });
    }
}

function kick() {
    if (!delivery && Date.now() >= nextAttempt) {
        delivery = send().catch(() => {}).finally(() => { delivery = null; });
    }
}

async function control(message) {
    if (message.type === 'start') await start(message.tabId);
    if (message.type === 'stop') await stop(message.tabId);
    if (message.type === 'automatic') {
        await update(data => { data.autoEnabled = message.enabled === true; });
        await syncAutomatic();
    }
    if (message.type === 'configure') {
        const key = message.key.trim();
        if (key && !/^[!-~]{24,256}$/.test(key)) throw new Error('Informe a chave do receptor.');
        if (key && !await chrome.permissions.contains({origins: [LOOPBACK]})) {
            throw new Error('Autorize a conexão com o endereço local.');
        }
        await update(data => { data.key = key; data.delivery = key ? 'offline' : 'local'; });
        nextAttempt = 0;
        kick();
    }
    if (message.type === 'retry') { nextAttempt = 0; kick(); }
    const data = await state();
    if (message.type === 'export') {
        return {events: data.queue.map(item => item.data)};
    }
    return {session: data.sessions[message.tabId] ?? null, last: data.last, enabled: Boolean(data.key),
        automatic: Boolean(data.autoEnabled),
        pending: data.queue.filter(item => !item.rejected).length,
        rejected: data.queue.filter(item => item.rejected).length, delivery: data.delivery};
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return;
    let task;
    if (message.type === 'capture-event') task = receive(message, sender).then(ok => ({ok}));
    else if (message.type === 'capture-ready') task = captureReady(message, sender);
    else if (message.type === 'capture-forecast') task = forecast(message, sender);
    else if (sender.url === chrome.runtime.getURL('training.html') && message.type === 'export') {
        task = control(message).then(result => ({ok: true, ...result}));
    }
    else if (sender.url === chrome.runtime.getURL('popup.html')) {
        task = control(message).then(result => ({ok: true, ...result}));
    }
    if (!task) return;
    task.then(respond, error => respond({ok: false, error: error.message}));
    return true;
});

chrome.tabs.onRemoved.addListener(tabId => { void closeSession(tabId, 'browser_closed').catch(() => {}); });
chrome.tabs.onUpdated.addListener((tabId, change) => {
    if (change.status === 'loading') void closeSession(tabId, 'terminated').catch(() => {});
});
chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === ALARM) kick();
});
async function closePreviousSessions(reason) {
    const data = await state();
    for (const [tabId, session] of Object.entries(data.sessions)) {
        await closeSession(Number(tabId), reason, session.id);
    }
}

chrome.runtime.onStartup.addListener(async () => {
    await closePreviousSessions('browser_closed');
    await syncAutomatic();
    kick();
});
chrome.runtime.onInstalled.addListener(({reason}) => {
    void (async () => {
        if (reason === 'update') await closePreviousSessions('terminated');
        await syncAutomatic();
    })().catch(() => {});
});
chrome.permissions.onRemoved.addListener(() => { void syncAutomatic().catch(() => {}); });
chrome.permissions.onAdded.addListener(() => { void syncAutomatic().catch(() => {}); });
void chrome.storage.local.setAccessLevel({accessLevel: 'TRUSTED_CONTEXTS'}).catch(() => {});
void chrome.alarms.get(ALARM).then(alarm => {
    if (!alarm) return chrome.alarms.create(ALARM, {periodInMinutes: 1});
}).catch(() => {});
kick();
