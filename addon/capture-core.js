globalThis.tokenSightCore ??= (() => {
const STOP = 'button:is([data-testid="stop-button"], [aria-label="Stop"], [aria-label="Stop generating"], [aria-label="Stop response"], [aria-label="Parar"], [aria-label="Parar de gerar"], [aria-label="Interromper"])';
const READY = 'button:is([data-testid="copy-turn-action-button"], [aria-label="Copy"], [aria-label="Copy response"], [aria-label="Copy message"], [aria-label="Copiar"], [aria-label="Copiar resposta"])';

// Executed in the browser. Only numeric measurements and temporary DOM keys leave the page.
function findComposer() {
    const provider = globalThis.tokenSightSites[location.origin];
    if (!provider) return null;
    return [...document.querySelectorAll(globalThis.tokenSightProfiles[provider].composer)]
        .find(element => element.getClientRects().length) ?? null;
}

function readVisibleTurn() {
    const composer = findComposer();
    if (!composer) return null;
    const provider = globalThis.tokenSightSites[location.origin];
    const profile = globalThis.tokenSightProfiles[provider];
    const main = composer.closest('main') ?? document;

    const stateKey = Symbol.for('tokensight.adapter.state');
    if (!window[stateKey]) {
        const state = { documentId: crypto.randomUUID(), keys: new WeakMap(), sendCount: 0, sentAt: 0, stoppedAt: 0 };
        const recordSend = () => {
            state.sendCount += 1;
            state.sentAt = performance.now();
        };
        document.addEventListener('click', (event) => {
            if (!(event.target instanceof Element)) return;
            if (event.target.closest(STOP)) state.stoppedAt = performance.now();
            else if (event.target.closest(profile.send ?? '[data-testid="send-button"], button[aria-label="Send"], button[aria-label="Enviar"]')) recordSend();
        }, true);
        document.addEventListener('submit', event => {
            if (event.target instanceof HTMLFormElement && event.target.querySelector(profile.composer)) recordSend();
        }, true);
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey &&
                !event.altKey && !event.metaKey && !event.isComposing && !event.repeat &&
                event.target instanceof Element && event.target.closest(profile.composer)) {
                recordSend();
            }
        }, true);
        window[stateKey] = state;
    }
    const state = window[stateKey];
    const roles = `${profile.user}, ${profile.assistant}`;
    const messages = [...main.querySelectorAll(roles)]
        .filter(element => element.getClientRects().length && !element.parentElement?.closest(roles));
    const userIndex = messages.findLastIndex(element => element.matches(profile.user));
    const user = messages[userIndex];
    const assistant = user && messages.slice(userIndex + 1).findLast(
        element => element.matches(profile.assistant),
    );
    const turn = assistant?.closest(profile.turn) ??
        assistant?.parentElement;
    const body = (element, selector) => selector ? element?.querySelector(selector) : null;
    const text = element => (body(element, element.matches(profile.user) ? profile.userBody : profile.body) ??
        element)?.innerText?.trim() ?? '';
    const bytes = (value) => new TextEncoder().encode(value).length;
    const key = element => {
        if (!element) return null;
        if (!state.keys.has(element)) state.keys.set(element, crypto.randomUUID());
        return element.dataset.messageId ??
            element.closest('[data-accepted-prompt-id]')?.dataset.acceptedPromptId ??
            body(element, profile.body)?.dataset.responseBody ?? state.keys.get(element);
    };
    const activity = assistant?.closest('[data-talvt-turn-state]')?.dataset.talvtTurnState;
    const generationActive = Boolean(document.querySelector(STOP)?.getClientRects().length) ||
        Boolean(profile.busy && assistant?.closest(profile.busy)) ||
        Boolean(activity && activity !== 'complete' && !assistant.hasAttribute('data-final-response'));
    const response = assistant ? text(assistant) : '';
    const model = assistant?.dataset.messageModelSlug ?? '';
    const prior = messages.slice(Math.max(0, userIndex - 8), Math.max(0, userIndex));
    const readyAction = turn?.querySelector(profile.ready ? `${READY}, ${profile.ready}` : READY);

    return {
        documentId: state.documentId,
        sendCount: state.sendCount,
        sendAgeMs: performance.now() - state.sentAt,
        userId: key(user),
        userBytes: user ? bytes(text(user)) : 0,
        assistantId: key(assistant),
        assistantBytes: bytes(response),
        model: /^[a-z0-9][a-z0-9._-]{0,63}$/.test(model) ? model : null,
        visibleContextMessages: prior.length,
        visibleContextBytes: prior.reduce((total, element) => total + bytes(text(element)), 0),
        generationActive,
        readyAction: Boolean(readyAction?.getClientRects().length) ||
            Boolean(profile.done && assistant?.matches(profile.done)),
        stoppedAt: state.stoppedAt,
    };
}


const QUIET_MS = 950;
const MAX_TURN_MS = 5 * 60 * 1000;

class TabCollector {
    constructor(write, browser, provider) {
        this.write = write;
        this.browser = browser;
        this.provider = provider;
        this.tabId = crypto.randomUUID();
        this.previous = null;
        this.usedSend = 0;
        this.turn = null;
    }

    start(snapshot, now, kind, previousAssistantId = null) {
        this.turn = {
            id: crypto.randomUUID(), userId: snapshot.userId,
            started: now - (kind === 'prompt' ? snapshot.sendAgeMs : 0),
            startedAt: new Date(Date.now() - (kind === 'prompt' ? snapshot.sendAgeMs : 0)).toISOString(),
            kind, inputBytes: snapshot.userBytes, model: null,
            contextMessages: snapshot.visibleContextMessages, contextBytes: snapshot.visibleContextBytes,
            ignoredAssistantId: previousAssistantId, outputBytes: null, firstOutputMs: null,
            ignoredAssistantBytes: this.previous.assistantBytes, stableSince: now,
            sawGenerating: false, stopBaseline: this.previous.stoppedAt,
        };
        this.write({...this.fields(), event: 'turn_started'});
    }

    fields() {
        return {
            turn_id: this.turn.id, tab_id: this.tabId, provider: this.provider,
            browser: this.browser, channel: 'web', adapter_version: this.provider + '-dom-1',
            kind: this.turn.kind, started_at: this.turn.startedAt,
            input_bytes: this.turn.inputBytes, model: this.turn.model,
            visible_context_messages: this.turn.contextMessages,
            visible_context_bytes: this.turn.contextBytes,
            max_output_tokens: null, input_tokens: null, output_tokens: null,
            usage_source: 'visible_text_bytes',
        };
    }

    finish(status, reason, now) {
        if (!this.turn) return;
        this.write({
            ...this.fields(), event: 'turn_finished', status, reason,
            finished_at: new Date().toISOString(), duration_ms: Math.round(now - this.turn.started),
            first_output_ms: this.turn.firstOutputMs, output_bytes: this.turn.outputBytes,
        });
        this.turn = null;
    }

    observe(snapshot, now) {
        const previous = this.previous;
        if (!snapshot || !previous || snapshot.documentId !== previous.documentId) {
            this.finish('incomplete', 'page_changed', now);
            this.previous = snapshot;
            this.usedSend = snapshot?.sendCount ?? 0;
            return;
        }

        if (this.turn && snapshot.userId !== this.turn.userId) {
            this.finish('incomplete', 'turn_changed', now);
        }

        if (snapshot.userId && snapshot.userId !== previous.userId &&
            snapshot.sendCount > this.usedSend && snapshot.sendAgeMs < 15_000) {
            this.usedSend = snapshot.sendCount;
            this.start(snapshot, now, 'prompt');
        }

        const knownUser = snapshot.userId && snapshot.userId === previous.userId &&
            snapshot.userId === this.lastCapturedUser;
        const startedGenerating = snapshot.generationActive && !previous.generationActive;
        const newAssistant = snapshot.assistantId && previous.assistantId &&
            snapshot.assistantId !== previous.assistantId;
        if (!this.turn && knownUser && (startedGenerating || newAssistant)) {
            this.start(snapshot, now, 'regeneration', previous.assistantId);
        }

        if (this.turn) {
            this.lastCapturedUser = this.turn.userId;
            const current = this.turn;
            current.sawGenerating ||= snapshot.generationActive;
            const newResponse = !current.ignoredAssistantId ||
                snapshot.assistantId !== current.ignoredAssistantId ||
                (current.sawGenerating && snapshot.assistantBytes !== current.ignoredAssistantBytes);
            if (newResponse && snapshot.assistantId && snapshot.assistantBytes > 0 &&
                snapshot.assistantBytes !== current.outputBytes) {
                current.outputBytes = snapshot.assistantBytes;
                current.model = snapshot.model;
                current.firstOutputMs ??= Math.round(now - current.started);
                current.stableSince = now;
            }
            if (snapshot.stoppedAt > current.stopBaseline) {
                this.finish('incomplete', 'user_stopped_generation', now);
            } else if (now - current.started > MAX_TURN_MS) {
                this.finish('incomplete', 'completion_timeout', now);
            } else if (current.outputBytes !== null && !snapshot.generationActive &&
                now - current.stableSince >= QUIET_MS && snapshot.readyAction) {
                this.finish('completed', 'visible_completion_signal', now);
            }
        }
        this.previous = snapshot;
    }
}
return {findComposer, readVisibleTurn, TabCollector};
})();
