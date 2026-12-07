import {randomUUID} from 'node:crypto';
import {appendFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {parseArgs} from 'node:util';
import {chromium} from 'playwright';
import {ADAPTER_VERSION, ORIGIN, readVisibleTurn} from './chatgpt.mjs';
import {TabCollector} from './tracker.mjs';
import {Delivery, startTunnel, validSshDestination} from './entrega.mjs';

const POLL_MS = 400;
const HEARTBEAT_MS = 15_000;
const activeOrigin = (url) => url === ORIGIN || url.startsWith(ORIGIN + '/');

async function run(browser, sync, ssh) {
    const started = performance.now();
    const now = Date.now();
    const launcherStarted = Number(process.env.TOKENSIGHT_STARTED_MS);
    const firstMs = Number.isSafeInteger(launcherStarted) && launcherStarted > 0 &&
        launcherStarted <= now ? launcherStarted : now;
    const setupMs = now - firstMs;
    const startedAt = new Date(firstMs).toISOString();
    const sessionId = randomUUID();
    const runtime = fileURLToPath(new URL('./runtime/', import.meta.url));
    const directory = resolve(runtime, 'sessions', sessionId);
    mkdirSync(directory, {recursive: true});
    const journal = resolve(directory, 'eventos.jsonl');
    const summary = resolve(directory, 'sessao.json');
    let delivery;
    let tunnel;
    const tabs = new Map();
    const counts = {started: 0, completed: 0, incomplete: 0};
    let context;
    let readyAt;
    let stopReason;
    let lastHeartbeat = started;

    function write(event) {
        const row = {schema_version: 1, session_id: sessionId, event_id: randomUUID(), ...event};
        appendFileSync(journal, JSON.stringify(row) + '\n', 'utf8');
        delivery?.enqueue(row, directory);
        if (event.event === 'turn_started') counts.started += 1;
        if (event.event === 'turn_finished') counts[event.status] += 1;
    }

    async function scan(page) {
        let tab = tabs.get(page);
        if (!activeOrigin(page.url())) {
            tab?.observe(null, performance.now());
            return;
        }
        if (!tab) {
            tab = new TabCollector(write, browser);
            tabs.set(page, tab);
        }
        let snapshot;
        try {
            snapshot = await page.evaluate(readVisibleTurn);
        } catch {
            // A tab can navigate or close between reading its URL and evaluating its DOM.
            return;
        }
        tab.observe(snapshot, performance.now());
    }

    const onInterrupt = () => { stopReason ??= 'ctrl_c'; };
    const onTerminate = () => { stopReason ??= 'terminated'; };
    process.on('SIGINT', onInterrupt);
    process.on('SIGTERM', onTerminate);

    try {
        if (ssh) tunnel = await startTunnel(ssh);
        if (sync) delivery = new Delivery(resolve(runtime, 'sessions'), process.env.TOKENSIGHT_KEY, tunnel?.port);
        write({event: 'session_started', started_at: startedAt, browser, adapter_version: ADAPTER_VERSION});
        console.log('Sessão TokenSight. Registros em ' + directory);
        context = await chromium.launchPersistentContext(resolve(runtime, 'profile-' + browser), {
            channel: browser,
            headless: false,
            viewport: null,
            acceptDownloads: false,
            timeout: 30_000,
        });
        context.on('close', () => { stopReason ??= 'browser_closed'; });
        const page = context.pages()[0] ?? await context.newPage();
        await page.goto(ORIGIN + '/', {waitUntil: 'domcontentloaded', timeout: 30_000});
        readyAt = performance.now();
        console.log('Coleta ativa. Faça login na janela, se necessário, e envie mensagens normalmente.');
        console.log('Para encerrar, feche a janela de coleta ou pressione Ctrl+C neste terminal.');
        while (!stopReason) {
            const pages = context.pages();
            if (pages.length === 0) {
                stopReason = 'browser_closed';
                break;
            }
            const currentPages = new Set(pages);
            for (const [seenPage, tab] of tabs) {
                if (currentPages.has(seenPage)) continue;
                tab.finish('incomplete', 'tab_closed', performance.now());
                tabs.delete(seenPage);
            }
            await Promise.all(pages.map(scan));
            const now = performance.now();
            if (now - lastHeartbeat >= HEARTBEAT_MS) {
                write({event: 'heartbeat', at: new Date().toISOString(),
                    duration_ms: setupMs + Math.round(now - started), ...counts});
                lastHeartbeat = now;
            }
            delivery?.kick();
            await pause(POLL_MS);
        }
    } catch (error) {
        if (!stopReason) {
            stopReason = 'collector_error';
            console.error('Falha no coletor (' + String(error.name) + '). Confira o navegador escolhido, a conexão e se o perfil de coleta já está aberto.');
            process.exitCode = 2;
        }
    } finally {
        for (const tab of tabs.values()) tab.finish('incomplete', 'session_ended', performance.now());
        await context?.close().catch(() => {});
        const finished = performance.now();
        const result = {
            schema_version: 1, session_id: sessionId, event: 'session_finished',
            browser, adapter_version: ADAPTER_VERSION, started_at: startedAt,
            finished_at: new Date().toISOString(), duration_ms: setupMs + Math.round(finished - started),
            setup_ms: setupMs,
            collection_ms: readyAt === undefined ? null : Math.round(finished - readyAt),
            stop_reason: stopReason, turns: counts,
        };
        write(result);
        writeFileSync(summary, JSON.stringify(result, null, 2) + '\n', 'utf8');
        try {
            await delivery?.flushBriefly();
        } finally {
            tunnel?.close();
        }
        process.off('SIGINT', onInterrupt);
        process.off('SIGTERM', onTerminate);
        console.log('Tempo de execução: ' + (result.duration_ms / 1000).toFixed(1) + ' s.');
        console.log('Turnos concluídos: ' + counts.completed + '. Incompletos: ' + counts.incomplete + '.');
    }
}

try {
    const {values} = parseArgs({options: {
        browser: {type: 'string', default: 'chrome'},
        sync: {type: 'boolean', default: false},
        ssh: {type: 'string'},
    }});
    if (!['chrome', 'msedge'].includes(values.browser)) throw new Error('browser deve ser chrome ou msedge');
    if ((values.sync || values.ssh) && (process.env.TOKENSIGHT_KEY?.length ?? 0) < 24) {
        throw new Error('Defina TOKENSIGHT_KEY com a mesma chave do receptor.');
    }
    if (values.ssh && !validSshDestination(values.ssh)) {
        throw new Error('Destino SSH inválido. Use usuario@notebook.');
    }
    await run(values.browser, values.sync || Boolean(values.ssh), values.ssh);
} catch (error) {
    if (/^(Defina TOKENSIGHT_KEY|Destino SSH inválido)/.test(error.message)) console.error(error.message);
    else console.error('Use coletar.cmd [--browser chrome|msedge] [--ssh usuario@notebook | --sync].');
    process.exitCode = 1;
}
