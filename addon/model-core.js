globalThis.tokenSightModel ??= (() => {
    const MIN_SAMPLES = 5;
    const WEB_TARGET = 'visible_output_bytes';
    const API_TARGET = 'provider_output_tokens';
    const version = 1;
    const integer = value => Number.isSafeInteger(value) && value >= 0;
    const id = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
    const round = value => Number(value.toFixed(2));
    const series = (row, target) => target === API_TARGET
        ? [row.provider, row.model, row.protocol, row.usage_semantics, row.dataset]
        : [row.provider, row.model ?? null];
    const seriesKey = (row, target) => JSON.stringify(series(row, target));
    const inputBand = bytes => bytes < 128 ? 0 : bytes < 512 ? 1 : 2;
    const bandKey = (row, target) => JSON.stringify([...series(row, target), inputBand(row.input_bytes),
        ...(target === API_TARGET ? [row.max_output_tokens] : [])]);
    const observed = (row, target) => target === API_TARGET ? row.output_tokens : row.output_bytes;

    function analyzeEvents(events) {
        const turns = new Map();
        let skipped = 0;
        let duplicates = 0;
        for (const row of events) {
            if (row?.event !== 'turn_finished') continue;
            const timestamp = Date.parse(row.finished_at);
            if (row.status !== 'completed' || row.usage_source !== 'visible_text_bytes' ||
                row.kind !== 'prompt' || row.channel !== 'web' || !integer(row.input_bytes) ||
                !integer(row.output_bytes) || row.output_bytes === 0 || !id(row.provider) ||
                (row.model != null && (typeof row.model !== 'string' ||
                    !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(row.model))) ||
                !id(row.session_id) || !id(row.turn_id) || !Number.isFinite(timestamp)) {
                skipped += 1;
                continue;
            }
            const key = JSON.stringify([row.provider, row.session_id, row.turn_id]);
            if (turns.has(key)) {
                duplicates += 1;
                continue;
            }
            turns.set(key, {provider: row.provider, model: row.model ?? null, session_id: row.session_id,
                input_bytes: row.input_bytes, output_bytes: row.output_bytes, timestamp});
        }
        return {rows: [...turns.values()].sort((a, b) => a.timestamp - b.timestamp), skipped, duplicates};
    }

    function analyzeTokenRecords(records) {
        const requests = new Map();
        let recognized = 0;
        let skipped = 0;
        let duplicates = 0;
        for (const row of records) {
            if (!row?.protocol || !row.request_id || !Object.hasOwn(row, 'output_tokens')) continue;
            recognized += 1;
            const timestamp = Date.parse(row.date);
            if (row.status !== 'succeeded' || row.usage_source !== 'provider_reported' ||
                row.limit_reached !== false || !integer(row.input_bytes) || !integer(row.output_tokens) ||
                !integer(row.max_output_tokens) || row.max_output_tokens < 1 ||
                ![row.provider, row.model, row.protocol, row.usage_semantics, row.request_id, row.family]
                    .every(value => typeof value === 'string' && /^[\w.-]{1,100}$/.test(value)) ||
                !Number.isFinite(timestamp)) {
                skipped += 1;
                continue;
            }
            const key = JSON.stringify([row.provider, row.protocol, row.request_id]);
            if (requests.has(key)) {
                duplicates += 1;
                continue;
            }
            const dataset = row.dataset === 'synthetic' ? 'synthetic' : 'api';
            requests.set(key, {provider: row.provider, model: row.model, protocol: row.protocol,
                usage_semantics: row.usage_semantics, dataset, session_id: row.family,
                input_bytes: row.input_bytes, output_tokens: row.output_tokens,
                max_output_tokens: row.max_output_tokens, timestamp});
        }
        return {recognized, rows: [...requests.values()].sort((a, b) => a.timestamp - b.timestamp), skipped, duplicates};
    }

    function summarize(values) {
        const sorted = [...values].sort((a, b) => a - b);
        const at = q => sorted[Math.ceil(sorted.length * q) - 1];
        const middle = sorted.length / 2;
        return {sample_count: sorted.length, median: sorted.length % 2 ? sorted[Math.floor(middle)] :
            (sorted[middle - 1] + sorted[middle]) / 2, p10: at(.1), p90: at(.9)};
    }

    function fit(rows, target = WEB_TARGET) {
        const groups = new Map();
        const bands = new Map();
        for (const row of rows) {
            for (const [map, key] of [[groups, seriesKey(row, target)], [bands, bandKey(row, target)]]) {
                const values = map.get(key) ?? [];
                values.push(observed(row, target));
                map.set(key, values);
            }
        }
        const aggregate = map => Object.fromEntries([...map].map(([key, values]) => [key, summarize(values)]));
        return {version, target, min_samples: MIN_SAMPLES,
            groups: aggregate(groups), bands: aggregate(bands)};
    }

    function estimate(model, row) {
        const group = model.groups[seriesKey(row, model.target)];
        const band = model.bands[bandKey(row, model.target)];
        if ((band?.sample_count ?? 0) >= model.min_samples) {
            return {...band, status: 'estimated', scope: 'input_band'};
        }
        if ((group?.sample_count ?? 0) >= model.min_samples) {
            return {...group, status: 'estimated', scope: 'provider_model'};
        }
        return {status: 'insufficient_data', sample_count: group?.sample_count ?? 0};
    }

    function evaluate(rows, target = WEB_TARGET) {
        const sessions = new Map();
        for (const row of rows) {
            const session = sessions.get(row.session_id) ?? [];
            session.push(row);
            sessions.set(row.session_id, session);
        }
        if (sessions.size < 2) return {status: 'insufficient_sessions', sessions: sessions.size};
        const groups = [...sessions.values()].sort((a, b) => a[0].timestamp - b[0].timestamp);
        const splitAt = groups.length - Math.ceil(groups.length / 5);
        const holdout = groups.slice(splitAt).flat();
        const cutoff = groups[splitAt][0].timestamp;
        const train = groups.slice(0, splitAt).filter(group => group.at(-1).timestamp < cutoff).flat();
        const model = fit(train, target);
        const predicted = holdout.map(row => ({row, prediction: estimate(model, row)}))
            .filter(item => item.prediction.status === 'estimated');
        const result = {training_rows: train.length, holdout_rows: holdout.length, predicted: predicted.length};
        if (!predicted.length) return {...result, status: 'insufficient_data'};
        const avg = fn => predicted.reduce((total, item) => total + fn(item), 0) / predicted.length;
        const unit = target === API_TARGET ? 'tokens' : 'bytes';
        return {...result, status: 'evaluated',
            ['mae_' + unit]: round(avg(({row, prediction}) => Math.abs(observed(row, target) - prediction.median))),
            coverage_percent: round(100 * avg(({row, prediction}) =>
                Number(prediction.p10 <= observed(row, target) && observed(row, target) <= prediction.p90))),
            ['mean_interval_width_' + unit]: round(avg(({prediction}) => prediction.p90 - prediction.p10))};
    }
    return { MIN_SAMPLES, WEB_TARGET, API_TARGET, analyzeEvents, analyzeTokenRecords, fit, estimate, evaluate };
})();
