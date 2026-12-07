(() => {
    if (globalThis.tokenSightCaptureLoaded) return;
    globalThis.tokenSightCaptureLoaded = true;
    const {findComposer, readVisibleTurn, TabCollector} = globalThis.tokenSightCore;
    let tracker;
    let forecast;
    let timer;
    let autoTimer;
    let sessionId;
    let heartbeatAt;
    let flushing;
    let detached = false;
    const outbox = [];
    const browser = /Edg\//.test(navigator.userAgent) ? 'msedge' : 'chrome';
    const provider = globalThis.tokenSightSites[location.origin];

    function detach() {
        detached = true;
        clearInterval(autoTimer);
        clearInterval(timer);
        tracker = null;
        forecast?.close();
    }

    function connected() {
        if (detached) return false;
        if (globalThis.chrome?.runtime?.id) return true;
        detach();
        return false;
    }

    async function send(message) {
        if (!connected()) return null;
        try {
            return await chrome.runtime.sendMessage(message);
        } catch (error) {
            if (/extension context invalidated/i.test(error?.message ?? '')) detach();
            return null;
        }
    }

    function flush() {
        if (flushing) return flushing;
        flushing = (async () => {
            while (outbox.length && !detached) {
                const event = outbox[0];
                const reply = await send({type: 'capture-event', sessionId, event});
                if (!reply?.ok) break;
                if (outbox[0] === event) outbox.shift();
            }
        })().finally(() => { flushing = null; });
        return flushing;
    }

    function scan() {
        if (!connected() || !tracker) return;
        const now = performance.now();
        tracker.observe(readVisibleTurn(), now);
        void forecast.refresh(findComposer(), now);
        if (now - heartbeatAt >= 15_000 && outbox.length < 100) {
            outbox.push({event: 'heartbeat', event_id: crypto.randomUUID()});
            heartbeatAt = now;
        }
        if (outbox.length) void flush();
    }

    function record(id) {
        if (!connected()) return;
        clearInterval(autoTimer);
        if (sessionId === id && tracker) return;
        clearInterval(timer);
        forecast?.close();
        outbox.length = 0;
        sessionId = id;
        forecast = globalThis.createTokenSightForecast(inputBytes =>
            send({type: 'capture-forecast', sessionId: id, inputBytes}));
        tracker = new TabCollector(event => {
            outbox.push({...event, event_id: crypto.randomUUID()});
        }, browser, provider);
        heartbeatAt = performance.now();
        scan();
        timer = setInterval(scan, 400);
    }

    async function announceReady() {
        if (!connected() || !readVisibleTurn()) return;
        clearInterval(autoTimer);
        const reply = await send({type: 'capture-ready', browser});
        if (reply?.sessionId) record(reply.sessionId);
    }

    chrome.runtime.onMessage.addListener((message, sender, respond) => {
        if (!connected() || sender.id !== chrome.runtime.id) return;
        if (message.type === 'capture-wake' && !tracker) {
            clearInterval(autoTimer);
            autoTimer = setInterval(announceReady, 1000);
            announceReady();
        }
        if (message.type === 'capture-probe') {
            respond({ready: Boolean(readVisibleTurn()), browser});
        }
        if (message.type === 'capture-start') {
            if (!readVisibleTurn()) {
                respond({ok: false});
                return;
            }
            record(message.sessionId);
            respond({ok: true});
        }
        if (message.type === 'capture-stop' && sessionId === message.sessionId) {
            clearInterval(autoTimer);
            clearInterval(timer);
            forecast?.close();
            if (tracker) {
                tracker.finish('incomplete', 'session_ended', performance.now());
                tracker = null;
            }
            flush().then(() => respond({ok: outbox.length === 0}));
            return true;
        }
    });

    if (provider) {
        autoTimer = setInterval(announceReady, 1000);
        announceReady();
    }
})();
