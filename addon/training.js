import {analyzeEvents, analyzeTokenRecords, estimate, evaluate, fit, MIN_SAMPLES,
    WEB_TARGET, API_TARGET} from './browser-model.js';

const STORAGE = {[WEB_TARGET]: 'tokenSightBrowserModel', [API_TARGET]: 'tokenSightApiModel'};
const models = {};
const get = id => document.getElementById(id);
const number = value => new Intl.NumberFormat('pt-BR').format(value);

function report() {
    const target = get('target').value;
    const data = models[target];
    const isApi = target === API_TARGET;
    const unit = isApi ? 'tokens' : 'bytes';
    const options = Object.entries(data?.model.groups ?? {})
        .filter(([, group]) => group.sample_count >= MIN_SAMPLES);
    get('prediction').hidden = options.length === 0;
    get('output-limit').hidden = !isApi;
    get('limit').disabled = !isApi;
    get('limit').required = isApi;
    get('result').textContent = '';
    if (!data) {
        get('report').textContent = 'Inclua a fila do navegador ou importe um arquivo JSONL para treinar.';
        return;
    }
    const evaluation = data.evaluation.status === 'evaluated'
        ? ` Avaliação em ${data.evaluation.predicted} exemplo(s): erro médio de ${number(data.evaluation['mae_' + unit])} ${unit} e cobertura de ${number(data.evaluation.coverage_percent)}%.`
        : ' Ainda faltam exemplos suficientes em grupos independentes para avaliar.';
    get('report').textContent = `${data.samples} ${isApi ? 'registro(s)' : 'turno(s)'} elegível(is), ${data.duplicates} duplicata(s) e ${data.skipped} excluído(s). ` +
        (options.length ? `${options.length} série(s) com preditor.` : ` São necessários ${MIN_SAMPLES} exemplos na mesma série.`) +
        (data.synthetic ? ` Inclui ${data.synthetic} exemplo(s) sintético(s), em séries próprias.` : '') + evaluation;
    get('series').replaceChildren(...options.map(([key]) => {
        const option = document.createElement('option');
        const [provider, model, protocol, semantics, dataset] = JSON.parse(key);
        option.value = key;
        option.textContent = [provider, model ?? 'modelo não informado',
            ...(isApi ? [protocol, semantics, dataset === 'synthetic' ? 'sintético' : 'API'] : [])].join(' / ');
        return option;
    }));
}

get('target').onchange = report;
get('fit').onsubmit = async event => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    try {
        const events = [];
        if (get('queue').checked) {
            const reply = await chrome.runtime.sendMessage({type: 'export'});
            if (!reply?.ok) throw new Error('Fila indisponível.');
            events.push(...reply.events);
        }
        for (const file of get('files').files) {
            if (file.size > 20 * 1024 * 1024) throw new Error('Cada arquivo deve ter até 20 MB.');
            let lineNumber = 0;
            for (const line of (await file.text()).split(/\r?\n/)) {
                lineNumber += 1;
                if (!line.trim()) continue;
                try { events.push(JSON.parse(line)); }
                catch { throw new Error('JSON inválido na linha ' + lineNumber + ' de ' + file.name + '.'); }
            }
        }
        const api = analyzeTokenRecords(events);
        const web = analyzeEvents(events);
        const recognized = api.recognized || events.some(row => row?.schema_version === 1 && row?.event) ||
            web.rows.length || web.skipped;
        if (!recognized && get('files').files.length) {
            throw new Error('Nenhum evento do TokenSight ou registro de uso da API foi reconhecido nos arquivos.');
        }
        const save = {};
        for (const [target, summary] of [[WEB_TARGET, web], [API_TARGET, api]]) {
            if (target === API_TARGET && !api.recognized) continue;
            const data = {model: fit(summary.rows, target), evaluation: evaluate(summary.rows, target),
                samples: summary.rows.length, duplicates: summary.duplicates, skipped: summary.skipped,
                synthetic: summary.rows.filter(row => row.dataset === 'synthetic').length};
            models[target] = data;
            if (Object.values(data.model.groups).some(group => group.sample_count >= MIN_SAMPLES)) {
                save[STORAGE[target]] = data;
            }
        }
        if (Object.keys(save).length) await chrome.storage.local.set(save);
        get('target').value = api.recognized ? API_TARGET : WEB_TARGET;
        report();
    } catch (error) { get('report').textContent = error.message; }
    finally { button.disabled = false; }
};

get('estimate').onsubmit = event => {
    event.preventDefault();
    const [provider, model, protocol, usage_semantics, dataset] = JSON.parse(get('series').value);
    const target = get('target').value;
    const prediction = estimate(models[target].model, {provider, model, protocol, usage_semantics, dataset,
        input_bytes: get('input').valueAsNumber, max_output_tokens: get('limit').valueAsNumber});
    const unit = target === API_TARGET ? 'tokens' : 'bytes';
    get('result').textContent = `${number(prediction.median)} ${unit}, faixa de ${number(prediction.p10)} a ${number(prediction.p90)} ${unit} (${prediction.sample_count} amostras).`;
};

get('download').onclick = () => {
    const target = get('target').value;
    const blob = new Blob([JSON.stringify(models[target].model, null, 2)], {type:'application/json'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = target === API_TARGET ? 'tokensight-modelo-api.json' : 'tokensight-modelo-web.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
};

const stored = await chrome.storage.local.get(Object.values(STORAGE));
for (const [target, key] of Object.entries(STORAGE)) if (stored[key]) models[target] = stored[key];
if (!models[WEB_TARGET] && models[API_TARGET]) get('target').value = API_TARGET;
report();
