import {randomUUID} from 'node:crypto';
import {ADAPTER_VERSION} from './chatgpt.mjs';

const QUIET_MS = 950;
const MAX_TURN_MS = 5 * 60 * 1000;

export class TabCollector {
    constructor(write, browser) {
        this.write = write;
        this.browser = browser;
        this.tabId = randomUUID();
        this.previous = null;
        this.usedSend = 0;
        this.turn = null;
    }

    start(snapshot, now, kind, previousAssistantId = null) {
        this.turn = {
            id: randomUUID(), userId: snapshot.userId,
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
            turn_id: this.turn.id, tab_id: this.tabId, provider: 'chatgpt',
            browser: this.browser, channel: 'web', adapter_version: ADAPTER_VERSION,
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
