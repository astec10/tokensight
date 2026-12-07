import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,cp,readFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {chromium} from 'playwright';

const root = resolve(import.meta.dirname);
const fixtureDir = await mkdtemp(join(root, 'addon-'));
const ext = join(fixtureDir, 'extension');
await cp(resolve(root, '../addon'), ext, {recursive:true});
const manifestPath = join(ext,'manifest.json');
const manifest = JSON.parse(await readFile(manifestPath,'utf8'));
manifest.host_permissions = [...new Set(manifest.optional_host_permissions)];
delete manifest.optional_host_permissions;
await writeFile(manifestPath, JSON.stringify(manifest));
const browser = await chromium.launchPersistentContext(join(fixtureDir,'profile'), {
    channel:'chromium', headless:true,
    args:['--disable-extensions-except='+ext,'--load-extension='+ext],
});
const received = [];
let server;
const wait = async (check) => {
    for(let i=0;i<40;i++){
        if(await check()) return;
        await new Promise(resolve => setTimeout(resolve,150));
    }
    throw Error('condition not reached');
};
const legacy = `<main><textarea id="prompt-textarea"></textarea>
<button data-testid="send-button">Enviar</button>
<div id="thread"><article><div data-message-author-role="user" data-message-id="existing">histórico anterior</div></article></div>
</main><script>
document.querySelector("button").onclick=()=>{
    document.getElementById("thread").insertAdjacentHTML("beforeend",
      '<article><div data-message-author-role="user" data-message-id="u1">olá</div></article>'+
      '<article><div data-message-author-role="assistant" data-message-id="a1" data-message-model-slug="gpt-fixture">resposta de teste</div>'+
      '<button data-testid="copy-turn-action-button">Copiar</button></article>');
};
</script>`;
const current = `<main><div role="main"><div id="thread">
<div data-accepted-prompt-id="before"><div data-user-message-bubble data-user-message-has-prompt>histórico anterior</div></div></div>
<form data-chatgpt-composer><div role="textbox" contenteditable="true" data-composer-markdown></div>
<button type="submit">Enviar</button></form></div></main><script>
document.querySelector("form").onsubmit=(event)=>{
    event.preventDefault();
    document.getElementById("thread").insertAdjacentHTML("beforeend",
      '<div data-talvt-turn-state="complete"><div data-accepted-prompt-id="u1"><div data-user-message-bubble data-user-message-has-prompt>olá</div></div>'+
      '<div data-chatgpt-assistant-response data-final-response><div data-response-body="a1">resposta de teste</div></div></div>');
};
</script>`;
const fixture = process.env.TOKENSIGHT_LEGACY_DOM ? legacy : current;
try {
    const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker');
    await browser.route('https://chatgpt.com/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:fixture}));
    const page=await browser.newPage();
    await page.goto('https://chatgpt.com/');
    const tabId=await worker.evaluate(async () => (await chrome.tabs.query({url:'https://chatgpt.com/*'}))[0].id);
    const call=(type,extra={})=>worker.evaluate(data => control(data),{type,tabId,...extra});
    assert.equal((await call('status')).pending,0);
    await call('start');
    await page.getByText('TokenSight · Previsão de resposta').waitFor();
    await page.getByText('0/5 amostras do navegador. Faltam 5.').waitFor();
    await worker.evaluate(async () => {
        const {fit} = globalThis.tokenSightModel;
        const rows = [110, 125, 150, 190, 210].map(output_bytes => ({
            provider:'chatgpt', model:null, input_bytes:12, output_bytes,
        }));
        await chrome.storage.local.set({tokenSightBrowserModel:{model:fit(rows)}});
    });
    const composer = page.locator('#prompt-textarea, [data-composer-markdown][contenteditable="true"]');
    await composer.fill('Um rascunho para previsão');
    await page.getByText('≈ 150 bytes · faixa de 110 a 210 bytes').waitFor();
    await page.getByText('Enviar').click();
    await wait(async () => (await call('status')).session?.turns.completed === 1);
    await call('stop');
    await page.getByText('TokenSight · Previsão de resposta').waitFor({state:'detached'});
    assert.equal((await call('status')).last.turns.completed,1);
    let queue = (await call('export')).events;
    assert.deepEqual(queue.map(event=>event.event),['session_started','turn_started','turn_finished','session_finished']);
    assert(!JSON.stringify(queue).includes('resposta de teste'));
    assert.equal(queue[2].input_bytes,4);
    assert(queue[3].duration_ms>=950);
    await writeFile(join(root,'addon-events.json'),JSON.stringify(queue));
    await call('configure',{key:'a'.repeat(32)});
    await wait(async () => (await call('status')).delivery === 'offline');
    assert.equal((await call('status')).pending,4);
    server=createServer((req,res)=>{
        let body='';
        req.on('data',chunk=>{body+=chunk;});
        req.on('end',()=>{
            assert.equal(req.headers.authorization,'Bearer '+'a'.repeat(32));
            received.push(JSON.parse(body));res.writeHead(201).end();
        });
    });
    await new Promise((resolve,reject)=>{server.on('error',reject);server.listen(8765,'127.0.0.1',resolve);});
    await call('retry');
    await wait(async () => (await call('status')).pending===0);
    assert.deepEqual(received,queue);
    await call('start');
    await page.reload();
    await wait(async () => !(await call('status')).session);
    const popup=await browser.newPage();
    await popup.goto(worker.url().replace('worker.js','popup.html'));
    await popup.getByText('Abra uma aba de IA compatível para coletar').waitFor();
    assert.equal(await popup.getByText('Tempo de coleta').isVisible(), false);
    assert.equal(await popup.getByRole('button', {name:'Baixar JSONL'}).isVisible(), false);
    await popup.getByText('Opções do addon').click();
    assert.equal(await popup.getByText('Tempo de coleta').isVisible(), true);
    assert.equal(await popup.getByRole('button', {name:'Baixar JSONL'}).isVisible(), true);
    console.log('Manifest V3: injeção, coleta, encerramento, cronômetro, fila offline, reenvio e popup verificados.');
}finally{
    await browser.close();
    server?.close();
}
