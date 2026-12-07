const get = id => document.getElementById(id);
const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
const sites = globalThis.tokenSightSites;
const supported = Boolean(tab?.url && sites[new URL(tab.url).origin]);
let current;
let busy = false;

function renderTimers() {
    const elapsed = current?.session ? Date.now() - current.session.started : current?.last?.duration ?? 0;
    const seconds = Math.floor(Math.max(0, elapsed) / 1000);
    get('duration').textContent = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
        .map(value => String(value).padStart(2, '0')).join(':');
    get('turns').textContent = current?.session?.turns.completed ?? current?.last?.turns.completed ?? 0;
}

function render() {
    const active = Boolean(current.session);
    get('capture').disabled = busy || !supported;
    get('capture').dataset.recording = active;
    get('capture').textContent = active ? 'Encerrar coleta' : 'Iniciar nesta aba';
    get('status').textContent = active ? 'Coleta ativa nesta aba' :
        supported ? 'Coleta parada' : 'Abra uma aba de IA compatível para coletar';
    get('automatic').disabled = busy;
    get('automatic').textContent = current.automatic ? 'Pausar coleta automática' : 'Ativar coleta automática';
    get('pending').textContent = current.pending + ' na fila' +
        (current.rejected ? ' · ' + current.rejected + ' rejeitado(s)' : '');
    get('retry').disabled = busy || !current.enabled;
    get('disconnect').disabled = busy || !current.enabled;
    get('export').disabled = busy || current.pending + current.rejected === 0;
    get('connection').textContent = {
        local: 'Somente nesta instalação do navegador.',
        offline: 'Aguardando o receptor pelo túnel SSH.',
        auth: 'O receptor recusou a chave.',
        online: 'Última entrega confirmada.',
    }[current.delivery];
    renderTimers();
}

async function command(type, extra = {}) {
    const result = await chrome.runtime.sendMessage({type, tabId: tab?.id, ...extra});
    if (!result?.ok) throw new Error(result?.error ?? 'O addon está indisponível.');
    if (type !== 'export') { current = result; render(); }
    return result;
}

async function act(action) {
    if (busy) return;
    busy = true;
    get('error').hidden = true;
    if (current) render();
    try { await action(); }
    catch (error) {
        get('error').textContent = error.message;
        get('error').hidden = false;
    } finally {
        busy = false;
        if (current) render();
    }
}

get('capture').onclick = () => act(() => command(current.session ? 'stop' : 'start'));
get('automatic').onclick = () => act(async () => {
    const enabled = !current.automatic;
    if (enabled && !await chrome.permissions.request({
        origins: Object.keys(sites).map(origin => origin + '/*'),
    })) throw new Error('Autorize os sites de IA para iniciar a coleta automática.');
    await command('automatic', {enabled});
});
get('retry').onclick = () => act(() => command('retry'));
get('disconnect').onclick = () => act(() => command('configure', {key: ''}));
get('configuration').onsubmit = event => {
    event.preventDefault();
    void act(async () => {
        const key = get('key').value.trim();
        if (!/^[!-~]{24,256}$/.test(key)) throw new Error('Informe a chave do receptor.');
        if (!await chrome.permissions.request({origins: ['http://127.0.0.1/*']})) {
            throw new Error('Autorize a conexão com o receptor local.');
        }
        await command('configure', {key});
        get('key').value = '';
    });
};
get('export').onclick = () => act(async () => {
    const {events} = await command('export');
    const blob = new Blob([events.map(event => JSON.stringify(event)).join('\n') + '\n'],
        {type: 'application/x-ndjson'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'tokensight-eventos.jsonl';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
});

await act(() => command('status'));
setInterval(renderTimers, 1000);
setInterval(() => { if (!busy) void command('status').catch(() => {}); }, 3000);
