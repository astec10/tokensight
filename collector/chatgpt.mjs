export const ORIGIN = 'https://chatgpt.com';
export const ADAPTER_VERSION = 'chatgpt-dom-1';

// Executed in the browser. Only numeric measurements and temporary DOM keys leave the page.
export function readVisibleTurn() {
    if (location.origin !== 'https://chatgpt.com') return null;
    const main = document.querySelector('main');
    if (!main || !document.querySelector('#prompt-textarea, [data-testid="send-button"], [data-testid="stop-button"]')) {
        return null;
    }

    const stateKey = Symbol.for('tokensight.adapter.state');
    if (!window[stateKey]) {
        const state = { documentId: crypto.randomUUID(), sendCount: 0, sentAt: 0, stoppedAt: 0 };
        const recordSend = () => {
            state.sendCount += 1;
            state.sentAt = performance.now();
        };
        document.addEventListener('click', (event) => {
            if (!(event.target instanceof Element)) return;
            if (event.target.closest('[data-testid="send-button"]')) recordSend();
            if (event.target.closest('[data-testid="stop-button"]')) state.stoppedAt = performance.now();
        }, true);
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey &&
                !event.altKey && !event.metaKey && !event.isComposing && !event.repeat &&
                event.target instanceof Element && event.target.closest('#prompt-textarea')) {
                recordSend();
            }
        }, true);
        window[stateKey] = state;
    }
    const state = window[stateKey];
    const messages = [...main.querySelectorAll('[data-message-author-role="user"], [data-message-author-role="assistant"]')];
    const userIndex = messages.findLastIndex((element) => element.dataset.messageAuthorRole === 'user');
    const user = messages[userIndex];
    const assistant = user && messages.slice(userIndex + 1).findLast(
        (element) => element.dataset.messageAuthorRole === 'assistant',
    );
    const turn = assistant?.closest('[data-testid^="conversation-turn-"], article') ??
        assistant?.parentElement;
    const text = (element) => element?.innerText?.trim() ?? '';
    const bytes = (value) => new TextEncoder().encode(value).length;
    const key = (element) => element?.dataset.messageId ?? null;
    const generationActive = Boolean(document.querySelector('[data-testid="stop-button"]')?.getClientRects().length);
    const response = text(assistant);
    const model = assistant?.dataset.messageModelSlug ?? '';
    const prior = messages.slice(Math.max(0, userIndex - 8), Math.max(0, userIndex));
    const readyAction = turn?.querySelector('[data-testid="copy-turn-action-button"], [data-testid="good-response-turn-action-button"], [data-testid="bad-response-turn-action-button"]');

    return {
        documentId: state.documentId,
        sendCount: state.sendCount,
        sendAgeMs: performance.now() - state.sentAt,
        userId: key(user),
        userBytes: bytes(text(user)),
        assistantId: key(assistant),
        assistantBytes: bytes(response),
        model: /^[a-z0-9][a-z0-9._-]{0,63}$/.test(model) ? model : null,
        visibleContextMessages: prior.length,
        visibleContextBytes: prior.reduce((total, element) => total + bytes(text(element)), 0),
        generationActive,
        readyAction: Boolean(readyAction?.getClientRects().length),
        stoppedAt: state.stoppedAt,
    };
}
