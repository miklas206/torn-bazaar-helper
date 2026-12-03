const {chromium}=require('playwright'), fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict');
const script=fs.readFileSync(path.join(__dirname,'../../bazaar-helper.user.js'),'utf8');
const items={1:{name:'Xanax',market_value:1000,sell_price:60},2:{name:'Flower',market_value:2000,sell_price:100},3:{name:'Can',market_value:3000,sell_price:60}};
async function fixture(browser,{mobile=false,view='add',fresh=false,gate=false,legacy=false}={}){
    const context=await browser.newContext({viewport:{width:mobile?390:1365,height:900},userAgent:mobile?'TornPDA Android':'Mozilla/5.0 Chrome Desktop'}),page=await context.newPage();
    const errors=[],calls=[],posts=[];page.on('pageerror',error=>errors.push(error.message));
    const native=(id,name,n)=>`<${view==='manage'?'div':'li'} class="${view==='manage'?'item___fixture':'clearfix'}"><div class="title-wrap"><span class="name-wrap"><span class="t-show">x${n}&nbsp;</span><span class="t-overflow">${name}</span><span class="t-hide">&nbsp;x${n}</span></span><span class="item-amount qty">×${n}</span></div>${view==='add'?`<div class="amount"><input id="q${id}" type="number" max="${n}" aria-label="Antal ${name}"></div>`:''}<div class="price"><input id="p${id}" class="input-money" value="${view==='manage'?'1,000':''}" aria-label="Pris ${name}"></div></${view==='manage'?'div':'li'}>`;
    const html=`<!doctype html><html><head><meta charset="utf-8"><style>body{background:#1b1b1b;color:#ddd;font:13px Arial;margin:16px}#bazaarRoot{max-width:1100px;margin:auto}.items-wrap{margin:0}.items-cont{padding:0;list-style:none}.items-cont li,.items-cont>div{display:grid;grid-template-columns:minmax(0,1fr) ${view==='add'?'60px ':''}90px;gap:8px;align-items:center;border-bottom:1px solid #444;padding:8px;background:#2b2b2b}.title-wrap{display:flex;align-items:center;flex-wrap:wrap;gap:5px}.price input,.amount input{box-sizing:border-box;width:100%;background:#111;border:1px solid #555;color:#ddd;padding:5px}button{cursor:pointer}h1{font-size:18px}.t-overflow{font-weight:bold}</style></head><body><div id="bazaarRoot"><form class="items-wrap"><h1>${view==='add'?'Add to your bazaar':'Manage your bazaar'}</h1><ul class="items-cont">${native('1a','Xanax',30)}${view==='add'?native('1b','Xanax',53):''}${native('2','Flower',20)}${native('3','Can',7)}</ul><button id="native-save" type="button">${view==='add'?'Add to Bazaar':'Save changes'}</button></form></div><script>document.querySelector('#native-save').addEventListener('click',()=>fetch('/bazaar.php',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify([...document.querySelectorAll('.price input')].map(input=>({price:input.value,quantity:input.closest('li,[class*="item___"]').querySelector('.amount input')?.value})))}));</script></body></html>`;
    await page.route('https://www.torn.com/**',route=>{
        if(route.request().method()==='POST'){posts.push(route.request().postDataJSON());return route.fulfill({contentType:'application/json',body:'{"success":true}'});}
        calls.push({url:route.request().url(),method:'GET'});return route.fulfill({contentType:'text/html',body:html});
    });
    let release;let gateOpen=!gate;const held=new Promise(resolve=>release=()=>{gateOpen=true;resolve();});
    await page.route('https://weav3r.dev/api/marketplace/*',async route=>{
        const id=Number(route.request().url().split('/').at(-1));calls.push({id,method:'GET',url:route.request().url()});if(!gateOpen)await held;
        await route.fulfill({contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:JSON.stringify(id===3?{broken:true}:{item_id:id,listings:[{player_id:123,price:1,quantity:100},{player_id:456,price:id*1000,quantity:100}]})});
    });
    await page.addInitScript(({mobile,fresh,items,legacy})=>{
        if(legacy)localStorage.setItem(mobile?'qlbh_pda_settings_v6':'qlbh_settings',JSON.stringify({apiKey:'upgrade-key'}));
        if(!fresh&&!localStorage.getItem('tba-test-initialized')){localStorage.setItem('tba_settings_v1',JSON.stringify({key:'test-key',enabled:true,ownId:0}));localStorage.setItem('tba-test-initialized','yes');}
        window.tornCalls=[];
        const answer=url=>{
            tornCalls.push(url);const parsed=new URL(url);
            if(parsed.searchParams.get('key')==='bad-key')return {error:{code:2,error:'Incorrect key'}};
            return parsed.searchParams.get('selections')==='items'?{items}:{player_id:123};
        };
        if(mobile)window.PDA_httpGet=(url)=>Promise.resolve(JSON.stringify(answer(url)));
        else{
            window.GM_getValue=(key,fallback)=>JSON.parse(localStorage.getItem(key)||'null')??fallback;
            window.GM_setValue=(key,value)=>localStorage.setItem(key,JSON.stringify(value));
            window.GM_xmlhttpRequest=options=>setTimeout(()=>options.onload({status:200,responseText:JSON.stringify(answer(options.url))}),80);
        }
    },{mobile,fresh,items,legacy});
    await page.goto('https://www.torn.com/bazaar.php#/'+view);
    async function inject(){await page.addScriptTag({content:script});await page.waitForSelector('#tba-panel');await page.mouse.click(2,2);}
    await inject();
    return {context,page,errors,calls,posts,release,inject};
}
async function addScenario(browser,mobile){
    const f=await fixture(browser,{mobile,gate:true}),{page}=f;
    await page.locator('#native-save').click();assert.equal(f.posts.length,0);
    await page.waitForSelector('.tba-rule',{state:'attached'});
    assert.equal(f.calls.filter(call=>call.id).length,0);
    assert.equal(await page.locator('[role=dialog],.qlbh-popup,.qlbh-wrapper').count(),0);
    const first=page.locator('#q1a').locator('xpath=ancestor::li'),flower=page.locator('#q2').locator('xpath=ancestor::li');
    await page.getByRole('button',{name:'Bazaar settings',exact:true}).click();
    const stockRules = page.getByLabel('Show saved stock rules on each row');
    const bounds = await page.locator('#tba-settings').boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0);
    if (mobile) assert.ok(Math.abs(bounds.y + bounds.height - page.viewportSize().height) < 2);
    else assert.equal(bounds.x,16);
    assert.equal(await stockRules.isChecked(),true);
    await stockRules.uncheck();
    await page.keyboard.press('Escape');
    assert.equal(await first.locator('[data-role=rule]').isVisible(),false);
    await page.reload();await f.inject();
    await page.getByRole('button',{name:'Bazaar settings',exact:true}).click();
    assert.equal(await stockRules.isChecked(),false);
    await stockRules.check();
    await page.getByRole('button',{name:'Close settings'}).click();
    const pick = first.getByRole('checkbox', {name:'Select Xanax'});
    await pick.check();
    await page.waitForFunction(()=>document.querySelector('#q1a').value==='1');
    await page.locator('#q1a').fill('4');
    await pick.uncheck();
    await page.waitForFunction(()=>document.querySelector('#q1a').value==='');
    await pick.check();
    await page.waitForFunction(()=>document.querySelector('#q1a').value==='4');
    await first.getByRole('button',{name:'Select all available Xanax'}).click();
    await page.waitForFunction(()=>document.querySelector('#q1a').value==='30');
    await pick.uncheck();
    assert.equal(f.posts.length,0);
    await first.locator('[data-role=rule]').selectOption('reserve');
    await first.locator('[data-role=keep]').fill('50');await page.locator('h1').click();
    await page.waitForFunction(()=>document.querySelector('#q1a').value==='30'&&document.querySelector('#q1b').value==='3');
    const second = page.locator('#q1b').locator('xpath=ancestor::li');
    await second.getByRole('checkbox', {name:'Select Xanax'}).uncheck();
    await page.waitForFunction(()=>document.querySelector('#q1b').value==='');
    await second.getByRole('button', {name:'Select all available Xanax'}).click();
    await page.waitForFunction(()=>document.querySelector('#q1b').value==='3');
    // Reapply the saved rule so both variants follow the shared budget again.
    await first.locator('[data-role=keep]').fill('49');
    await page.locator('h1').click();
    await first.locator('[data-role=keep]').fill('50');
    await page.locator('h1').click();
    await flower.locator('[data-role=rule]').selectOption('all');
    await page.waitForFunction(()=>document.querySelector('#q2').value==='20');
    await page.locator('#native-save').click();assert.equal(f.posts.length,0);
    await page.locator('#q1a').fill('25');await page.locator('#p1a').fill('1,234');
    await page.waitForFunction(()=>document.querySelector('#q1b').value==='8');
    f.release();
    await page.waitForFunction(()=>document.querySelector('#p1b').value==='999'&&document.querySelector('#p2').value==='1,999');
    await page.locator('#q2').fill('0');
    await page.waitForFunction(()=>!document.querySelector('#p2').dataset.tbaState);
    await page.locator('#q2').fill('20');
    await page.waitForSelector('#p2[data-tba-state=ready]');
    assert.equal(await page.locator('#p1a').inputValue(),'1,234');
    assert.equal(await page.locator('#p1a').getAttribute('title'),'Bazaar Auto: Your manual price.');
    assert.equal(f.calls.filter(call=>call.id===1).length,1);assert.equal(f.calls.filter(call=>call.id===2).length,1);
    assert.equal(f.calls.filter(call=>call.id===3).length,0);
    assert.ok(f.calls.filter(call=>call.id).every(call=>!call.url.includes('test-key')));
    await page.locator('#q1b').fill('9');
    // A loaded variant can become collapsed after a manual edit. It still counts.
    await page.locator('#q1b').evaluate(el=>el.closest('li').style.display='none');
    await page.locator('#native-save').click();assert.equal(f.posts.length,0);
    assert.match(await page.locator('[data-role=status]').textContent(),/stock reserve/);
    await page.locator('#q1b').evaluate(el=>el.closest('li').style.display='');
    await page.locator('#q1b').fill('8');await page.locator('#native-save').click();await page.waitForTimeout(100);assert.equal(f.posts.length,1);
    await page.reload();await f.inject();await page.waitForSelector('.tba-rule',{state:'attached'});
    await page.waitForFunction(()=>document.querySelector('#q1a').value==='30'&&document.querySelector('#q1b').value==='3'&&document.querySelector('#q2').value==='20');
    assert.equal(await first.locator('[data-role=keep]').inputValue(),'50');
    await page.waitForFunction(()=>document.querySelector('#p2').value==='1,999');
    await page.locator('#q3').fill('1');
    await page.waitForSelector('#p3[data-tba-state=error]');
    const failed=f.calls.filter(call=>call.id===3).length;
    await page.locator('h1').click();await page.waitForTimeout(400);assert.equal(f.calls.filter(call=>call.id===3).length,failed);
    await page.locator('#native-save').click();assert.equal(f.posts.length,1);
    await page.locator('#p3').fill('9,999');await page.locator('#native-save').click();await page.waitForTimeout(100);assert.equal(f.posts.length,2);
    assert.deepEqual(f.errors,[]);
    await page.screenshot({path:path.join(__dirname,`artifacts/add-${mobile?'pda':'pc'}.png`),fullPage:true});
    assert.equal(await page.locator('#tba-panel').evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
    await f.context.close();console.log('PASS '+(mobile?'PDA':'PC')+' Add: no unselected requests, reserve across variants, remembered all, pending guard, manual price, failure, native submit, reload');
}
async function manageScenario(browser,mobile){
    const f=await fixture(browser,{mobile,view:'manage',gate:true}),{page}=f;
    // This edit precedes completion of the catalogue/profile requests.
    await page.locator('#p2').fill('1,234');
    await page.waitForFunction(()=>document.querySelector('#p1a').dataset.tbaState==='pending');
    await page.locator('#native-save').click();assert.equal(f.posts.length,0);
    f.release();await page.waitForFunction(()=>document.querySelector('#p1a').value==='999');
    await page.waitForSelector('#p3[data-tba-state=error]');
    assert.equal(await page.locator('#p2').inputValue(),'1,234');assert.equal(f.calls.filter(call=>call.id===2).length,0);
    await page.locator('#p3').fill('3,000');
    await page.locator('[data-action=refresh]').click();await page.waitForFunction(()=>document.querySelector('#p1a').dataset.tbaState==='ready');
    assert.equal(await page.locator('#p2').inputValue(),'1,234');assert.equal(await page.locator('#p3').inputValue(),'3,000');
    await page.locator('#p2').evaluate(el=>{el.closest('[class*="item___"]').querySelector('.t-overflow').textContent='Xanax';el.value='1,000';});
    await page.waitForFunction(()=>document.querySelector('#p2').value==='999');
    await page.getByRole('button',{name:'Bazaar settings',exact:true}).click();
    const undercut = page.getByLabel('Undercut amount');
    await undercut.fill('500'); await undercut.press('Tab');
    await page.waitForFunction(()=>document.querySelector('#p1a').value==='900');
    const floor = page.getByLabel('Minimum market price');
    await floor.fill('80'); await floor.press('Tab');
    await page.waitForFunction(()=>document.querySelector('#p1a').value==='800');
    await page.getByRole('button',{name:'Close settings'}).click();
    await page.locator('#native-save').click();await page.waitForTimeout(100);assert.equal(f.posts.length,1);
    await page.screenshot({path:path.join(__dirname,`artifacts/manage-${mobile?'pda':'pc'}.png`),fullPage:true});assert.deepEqual(f.errors,[]);
    await f.context.close();console.log('PASS '+(mobile?'PDA':'PC')+' Manage: automatic prices, own seller excluded, early manual edits, failed source, refresh, single native save');
}
async function installScenario(browser,mobile){
    const f=await fixture(browser,{mobile,fresh:true}),{page}=f;
    await page.waitForTimeout(250);assert.equal((await page.evaluate(()=>tornCalls)).length,0);assert.equal(f.calls.filter(call=>call.id).length,0);
    assert.equal(await page.locator('[data-action=settings]').getAttribute('aria-label'),'Bazaar settings');
    assert.equal(await page.locator('[data-action=refresh]').innerText(),'Refresh prices');
    assert.equal(await page.locator('[name=key]').getAttribute('aria-label'),'Torn API key');
    await page.locator('[data-action=settings]').click();
    await page.locator('[name=key]').fill('bad-key');await page.locator('[data-action=save-key]').click();
    await page.waitForFunction(()=>document.querySelector('[data-role=status]').textContent.includes('API error 2'));
    await page.locator('h1').click();await page.locator('[data-action=refresh]').click();await page.waitForTimeout(250);
    assert.equal((await page.evaluate(()=>tornCalls)).filter(url=>url.includes('bad-key')).length,1);
    await page.locator('[data-action=settings]').click();await page.locator('[name=key]').fill('test-key');await page.locator('[data-action=save-key]').click();
    await page.waitForSelector('.tba-rule',{state:'attached'});assert.deepEqual(f.errors,[]);assert.equal(f.posts.length,0);
    await f.context.close();console.log('PASS '+(mobile?'PDA':'PC')+' fresh install, key rejection lock, replacement, no-key/no-selection makes no market requests');
}
async function pauseScenario(browser){
    const f=await fixture(browser,{view:'manage',gate:true}),{page}=f;
    await page.waitForFunction(()=>document.querySelector('#p1a').dataset.tbaState==='pending');
    for(let tries=0;!f.calls.some(call=>call.id===1)&&tries<100;tries++)await page.waitForTimeout(50);
    assert.ok(f.calls.some(call=>call.id===1));
    // Headless Chromium does not consistently model OS tab focus. Simulate only
    // that browser signal; the controller and native form remain unchanged.
    await page.evaluate(()=>{window.tbaNativeFocus=document.hasFocus.bind(document);document.hasFocus=()=>false;window.dispatchEvent(new Event('blur'));});
    f.release();await page.waitForTimeout(250);
    assert.equal(await page.locator('#p1a').inputValue(),'1,000');
    await page.evaluate(()=>{document.hasFocus=window.tbaNativeFocus;window.dispatchEvent(new Event('focus'));});
    await page.mouse.click(2,2);await page.waitForFunction(()=>document.querySelector('#p1a').value==='999');
    assert.equal(f.calls.filter(call=>call.id===1).length,1);
    await page.evaluate(()=>{const row=document.createElement('li');row.className='clearfix';row.innerHTML='<div class="title-wrap"><span class="name-wrap"><span class="t-overflow">Xanax</span></span></div><div class="price"><input id="late-price" class="input-money" value="1,000"></div>';document.querySelector('.items-cont').appendChild(row);});
    await page.waitForFunction(()=>document.querySelector('#late-price').value==='999');assert.equal(f.calls.filter(call=>call.id===1).length,1);
    assert.deepEqual(f.errors,[]);assert.equal(f.posts.length,0);await f.context.close();console.log('PASS simulated focus pause/resume, no background writes, late native fields reuse cached prices');
}
(async()=>{fs.mkdirSync(path.join(__dirname,'artifacts'),{recursive:true});const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox']});try{for(const mobile of process.env.TBA_PAUSE_ONLY?[]:[false,true]){const upgrade=await fixture(browser,{mobile,fresh:true,legacy:true});
        assert.equal(await upgrade.page.locator('[name=key]').inputValue(),'upgrade-key');
        assert.equal(await upgrade.page.locator('[name=enabled]').isChecked(),false);
        assert.equal(await upgrade.page.evaluate(()=>window.tornCalls.length),0);
        await upgrade.context.close();
        await require('./overview.cjs')(browser,mobile);
        await installScenario(browser,mobile);await addScenario(browser,mobile);await manageScenario(browser,mobile);}await pauseScenario(browser);}finally{await browser.close();}})().catch(error=>{console.error(error);process.exitCode=1;});
