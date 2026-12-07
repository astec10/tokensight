globalThis.createTokenSightForecast ??= (request) => {
    document.querySelector('[data-tokensight-forecast]')?.remove();
    const host = document.createElement('div');
    host.dataset.tokensightForecast = '';
    const shadow = host.attachShadow({mode: 'open'});
    const style = document.createElement('style');
    style.textContent = `
        :host { display: block; margin: 4px 0; color: inherit; }
        .forecast { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 9px;
            padding: 3px 10px; font: 12px/1.45 system-ui, sans-serif; }
        strong { font-weight: 650; }
        .summary { opacity: .82; }
    `;
    const strip = document.createElement('aside');
    strip.className = 'forecast';
    const label = document.createElement('strong');
    label.textContent = 'TokenSight · Previsão de resposta';
    const summary = document.createElement('span');
    summary.className = 'summary';
    summary.role = 'status';
    summary.textContent = 'Carregando histórico…';
    strip.append(label, summary);
    shadow.append(style, strip);

    const encoder = new TextEncoder();
    const numbers = new Intl.NumberFormat('pt-BR', {maximumFractionDigits: 0});
    let generation = 0;
    let previousBytes;
    let refreshAt = 0;
    let displayedBytes;

    return {
        async refresh(composer, now) {
            if (!composer) {
                host.remove();
                return;
            }
            const anchor = composer.closest('form, [data-chatgpt-composer]') ?? composer.parentElement;
            if (!anchor) return;
            if (host.previousElementSibling !== anchor) anchor.after(host);
            const value = 'value' in composer ? composer.value : composer.innerText;
            const bytes = encoder.encode(value?.trim() ?? '').length;
            if (bytes === previousBytes && now < refreshAt) return;
            previousBytes = bytes;
            refreshAt = now + 5000;
            const requestedGeneration = ++generation;
            if (bytes !== displayedBytes) summary.textContent = bytes ? 'Calculando…' : 'Digite uma pergunta.';
            const reply = await request(bytes);
            if (generation !== requestedGeneration) return;
            const prediction = reply?.prediction;
            if (!prediction) {
                summary.textContent = 'Histórico indisponível nesta aba.';
                return;
            }
            displayedBytes = bytes;
            if (prediction.status === 'insufficient_data') {
                const missing = Math.max(1, reply.minimum - prediction.sample_count);
                summary.textContent = `${prediction.sample_count}/${reply.minimum} amostras do navegador. Faltam ${missing}.`;
            } else if (bytes === 0) {
                summary.textContent = 'Digite uma pergunta para estimar o tamanho da resposta.';
            } else {
                const n = number => numbers.format(number);
                summary.textContent = `≈ ${n(prediction.median)} bytes · faixa de ${n(prediction.p10)} a ${n(prediction.p90)} bytes`;
            }
        },
        close() {
            generation += 1;
            host.remove();
        },
    };
};
