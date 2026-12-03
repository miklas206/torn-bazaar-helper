const {test}=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
function setup(overrides={}){
    let current=1,active=true;const calls=[];
    const context=vm.createContext({URL,AbortController,setTimeout,clearTimeout,window:{},
        fetch:async(url,options)=>{calls.push({url,options,time:current,bridge:false});return{ok:true,json:async()=>({listings:[]})};},
        GM_xmlhttpRequest:options=>{calls.push({url:options.url,options,time:current,bridge:true});options.onload({status:200,responseText:'{"items":{},"player_id":123}'});},...overrides});
    vm.runInContext(['model.js','api.js'].map(name=>fs.readFileSync(path.join(__dirname,'../src',name),'utf8')).join('\n')+'\nglobalThis.factory=createBazaarApi;',context);
    const api=context.factory({active:()=>active,key:()=> 'test-key',now:()=>current,sleep:async ms=>{current+=ms;}});
    return{api,calls,setActive:value=>active=value,advance:ms=>current+=ms};
}
test('deduplicates parallel requests, caches, and keeps credentials off Weav3r',async()=>{
    const f=setup();await Promise.all([f.api.market(1),f.api.market(1)]);await f.api.market(1);assert.equal(f.calls.length,1);
    assert.equal(f.calls[0].url,'https://weav3r.dev/api/marketplace/1');assert.equal(f.calls[0].options.credentials,'omit');
    assert.equal(JSON.stringify(f.calls[0]).includes('test-key'),false);
});
test('paces Torn and Weav3r independently',async()=>{
    const f=setup();await Promise.all([f.api.items(),f.api.profile()]);
    assert.equal(f.calls[1].time-f.calls[0].time,2100);
    await f.api.market(1);await f.api.market(2);assert.equal(f.calls[3].time-f.calls[2].time,1100);
});
test('pauses queued requests when focus/activity is lost',async()=>{
    const f=setup();f.setActive(false);await assert.rejects(f.api.market(1),/pause/);assert.equal(f.calls.length,0);
    f.setActive(true);await f.api.market(1);assert.equal(f.calls.length,1);
});
test('an invalid key is rejected once and then locked for this session',async()=>{
    let calls=0;const f=setup({GM_xmlhttpRequest:options=>{calls++;options.onload({status:200,responseText:'{"error":{"code":2}}'});}});
    await assert.rejects(f.api.items(),/API error 2/);await assert.rejects(f.api.profile(),/rejected/);f.api.clear();
    await assert.rejects(f.api.items(),/rejected/);assert.equal(calls,1);
});
test('HTTP rejection does not trigger a bridge retry and 429 creates a cooldown',async()=>{
    let calls=0,bridges=0;const f=setup({fetch:async()=>{calls++;return{ok:false,status:429};},GM_xmlhttpRequest:()=>bridges++});
    await assert.rejects(f.api.market(1),/429/);await assert.rejects(f.api.market(2),/minut/);assert.equal(calls,1);assert.equal(bridges,0);
    f.advance(60001);await assert.rejects(f.api.market(2),/429/);assert.equal(calls,2);
});
test('a blocked browser connection can use the userscript bridge',async()=>{
    let browser=0,bridge=0;const f=setup({fetch:async()=>{browser++;throw TypeError('CORS');},GM_xmlhttpRequest:options=>{bridge++;options.onload({status:200,responseText:'{"listings":[]}'});}});
    await f.api.market(1);assert.equal(browser,1);assert.equal(bridge,1);
});
test('invalid JSON never triggers another transport',async()=>{
    let bridge=0;const f=setup({fetch:async()=>({ok:true,json:async()=>{throw Error('invalid');}}),GM_xmlhttpRequest:()=>bridge++});
    await assert.rejects(f.api.market(1),/JSON/);assert.equal(bridge,0);
});
