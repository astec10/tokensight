import {appendFileSync, existsSync, readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';

export function validSshDestination(destination) {
    return !destination.startsWith('-') &&
        /^[a-zA-Z0-9_.-]+@[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(destination);
}

export async function startTunnel(destination) {
    if (!validSshDestination(destination)) throw new Error('Destino SSH inválido. Use usuario@notebook.');
    const port = await new Promise((resolve, reject) => {
        const socket = createServer();
        socket.once('error', reject);
        socket.listen(0, '127.0.0.1', () => {
            const {port} = socket.address();
            socket.close((error) => error ? reject(error) : resolve(port));
        });
    });
    let child;
    let retry;
    let closed = false;
    function connect() {
        child = spawn('ssh', [
            '-N', '-T', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes',
            '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15',
            '-o', 'ServerAliveCountMax=3', '-L', '127.0.0.1:' + port + ':127.0.0.1:8765',
            destination,
        ], {stdio: 'ignore', windowsHide: true});
        child.once('error', () => {});
        child.once('close', () => {
            if (closed) return;
            console.warn('Túnel SSH indisponível. Nova tentativa em 10 s.');
            retry = setTimeout(connect, 10_000);
        });
    }
    connect();
    return {
        port,
        close() {
            closed = true;
            clearTimeout(retry);
            child?.kill();
        },
    };
}

export class Delivery {
    constructor(sessions, token, port = 8765) {
        if (!token || token.length < 24) {
            throw new Error('Defina TOKENSIGHT_KEY com a mesma chave do receptor.');
        }
        this.token = token;
        this.endpoint = 'http://127.0.0.1:' + port + '/v1/events';
        this.pending = [];
        this.retryAt = 0;
        this.running = null;
        this.lastError = null;
        for (const entry of readdirSync(sessions, {withFileTypes: true})) {
            if (!entry.isDirectory()) continue;
            const directory = join(sessions, entry.name);
            const journal = join(directory, 'eventos.jsonl');
            const ack = join(directory, 'enviados.txt');
            const rejected = join(directory, 'rejeitados.jsonl');
            if (!existsSync(journal)) continue;
            const delivered = new Set(existsSync(ack) ? readFileSync(ack, 'utf8').split(/\r?\n/) : []);
            if (existsSync(rejected)) {
                for (const line of readFileSync(rejected, 'utf8').split(/\r?\n/)) {
                    try { delivered.add(JSON.parse(line).event_id); } catch { continue; }
                }
            }
            for (const line of readFileSync(journal, 'utf8').split(/\r?\n/)) {
                if (!line) continue;
                let event;
                try { event = JSON.parse(line); } catch { continue; }
                if (event.event_id && !delivered.has(event.event_id)) this.enqueue(event, directory);
            }
        }
    }

    enqueue(event, directory) {
        this.pending.push({event, directory});
    }

    kick() {
        if (!this.running && this.pending.length && Date.now() >= this.retryAt) {
            this.running = this.drain().finally(() => { this.running = null; });
        }
        return this.running;
    }

    async drain() {
        const stopAt = Date.now() + 3000;
        while (this.pending.length && Date.now() < stopAt) {
            const {event, directory} = this.pending[0];
            try {
                const response = await fetch(this.endpoint, {
                    method: 'POST',
                    headers: {'Authorization': 'Bearer ' + this.token, 'Content-Type': 'application/json'},
                    body: JSON.stringify(event),
                    redirect: 'error',
                    signal: AbortSignal.timeout(Math.max(1, stopAt - Date.now())),
                });
                if ([400, 409, 413].includes(response.status)) {
                    await response.body?.cancel();
                    appendFileSync(join(directory, 'rejeitados.jsonl'),
                        JSON.stringify({event_id: event.event_id, status: response.status}) + '\n', 'utf8');
                    this.pending.shift();
                    console.warn('Evento rejeitado pelo receptor e preservado no diário. HTTP ' + response.status);
                    continue;
                }
                if (!response.ok) throw new Error('HTTP ' + response.status);
                await response.body?.cancel();
                appendFileSync(join(directory, 'enviados.txt'), event.event_id + '\n', 'utf8');
                this.pending.shift();
                this.lastError = null;
            } catch (error) {
                if (this.lastError !== error.message) {
                    console.warn('Entrega pendente para o notebook (' + error.message + '). Os eventos continuam salvos localmente.');
                    this.lastError = error.message;
                }
                this.retryAt = Date.now() + 5000;
                break;
            }
        }
    }

    async flushBriefly() {
        await this.kick();
        if (this.pending.length) console.log('Eventos pendentes de envio: ' + this.pending.length);
    }
}
