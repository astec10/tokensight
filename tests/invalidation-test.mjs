import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
const source=await readFile(new URL('../addon/capture.js',import.meta.url),'utf8');
const settle=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
function boot(sendMessage){
    let clock=0, last=0;
    const timers=new Map();
    const runtime={id:'fixture',sendMessage,onMessage:{addListener(){}}};
    const chrome={runtime};
    const context={chrome, location:{origin:'https://chatgpt.com'},navigator:{userAgent:'fixture'},
        tokenSightSites:{'https://chatgpt.com':'chatgpt'},
        createTokenSightForecast:()=>({refresh(){},close(){}}),
        tokenSightCore:{findComposer:()=>null,readVisibleTurn:()=>({}),TabCollector:class{
            constructor(write){this.write=write;}
            observe(){}
        }},
        crypto:{randomUUID:()=>String(++last)},performance:{now:()=>clock},
        clearInterval:id=>timers.delete(id),setInterval:(cb)=>{timers.set(++last,cb);return last;},
    };
    runInNewContext(source,context);
    return {timers,chrome,tickAt(time){clock=time;for(const task of [...timers.values()])task();}};
}
const invalid=new Error('Extension context invalidated.');
const throwOnReady=boot(()=>{throw invalid;});
await settle();
assert.equal(throwOnReady.timers.size,0);
for (const fail of [()=>{throw invalid;},()=>Promise.reject(invalid)]) {
    let sends=0;
    const detached=boot(msg=>{sends++;return msg.type==='capture-ready'?Promise.resolve({sessionId:'s'}):fail();});
    await settle();
    assert.equal(detached.timers.size,1);
    detached.tickAt(16000);
    await settle();
    assert.equal(detached.timers.size,0);
    detached.tickAt(32000);
    assert.equal(sends,2);
}
let transientCount=0;
const transient=boot(msg=>{
    if(msg.type==='capture-ready')return Promise.resolve({sessionId:'s'});
    return ++transientCount===1?Promise.reject(new Error('The message port closed.')):Promise.resolve({ok:true});
});
await settle();
transient.tickAt(16000);
await settle();
assert.equal(transient.timers.size,1);
transient.tickAt(17000);
await settle();
assert.equal(transientCount,2);
transient.chrome.runtime.id=undefined;
transient.tickAt(18000);
assert.equal(transient.timers.size,0);
console.log('Contexto inválido síncrono, rejeição assíncrona, perda de runtime e falha temporária verificados.');
