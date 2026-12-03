const assert = require('node:assert/strict');
const path = require('node:path');
module.exports = async function testOverview(browser, mobile) {
    const page = await browser.newPage({ viewport: {width: mobile ? 390 : 1280, height: 800} });
    const listings = [{price: 500, quantity: 3, market_price: 250}, {price: 95, quantity: 2, market_price: 100},
        {price: 90, quantity: 1, market_price: 100}, {price: 50, quantity: 4, market_price: 0}];
    const html = '<div id="bazaarRoot"><a href="#/add">Add items</a><a href="#/manage">Manage items</a><a href="profiles.php?XID=12">Your Profile</a><div data-testid="item"><div data-testid="price">$500<div class="rates___x high___x">100%</div></div><span data-testid="amount-value">3</span></div></div>';
    await page.route('https://www.torn.com/**', route => route.fulfill({contentType:'text/html', body:html}));
    await page.goto('https://www.torn.com/bazaar.php#/');
    await page.addScriptTag({path:path.join(__dirname,'../../bazaar-helper.user.js')});
    const panel = page.locator('#tba-overview');
    await panel.waitFor();
    assert.match(await panel.innerText(), /Loaded stock subtotal · \$1,500/);
    await page.evaluate(items => {
        const grid = document.createElement('div');
        grid.dataset.testid = 'bazaar-items';
        grid.__reactFiber$test = {memoizedProps:{rows:[{rowItems:items.map(item => ({amount:item.quantity,price:item.price,averagePrice:item.market_price}))}]}};
        document.querySelector('#bazaarRoot').append(grid);
    }, listings);
    await page.waitForFunction(()=>document.querySelector('#tba-overview').textContent.includes('$1,980'));
    assert.match(await panel.innerText(), /1 above · 1 below · 1 within 5%.*1 unassessed/);
    await page.getByRole('button',{name:'Bazaar settings',exact:true}).click();
    const range = page.getByLabel('Price comparison range');
    await range.fill('10'); await range.press('Tab');
    await page.waitForFunction(()=>document.querySelector('#tba-overview').textContent.includes('1 above · 0 below · 2 within 10%'));
    assert.equal(await page.locator('[data-tba-outlier="Above market"]').count(),1);
    await page.getByLabel('Highlight price outliers').uncheck();
    await page.locator('[data-tba-outlier]').waitFor({state:'detached'});
    await page.getByRole('button',{name:'Close settings'}).click();
    await page.evaluate(()=>{
        const grid = document.querySelector('[data-testid=bazaar-items]');
        grid.__reactFiber$test.memoizedProps.rows = [];
        grid.className = 'empty';
    });
    await page.getByText('Your bazaar is empty.').waitFor();
    await page.evaluate(()=>{history.replaceState(null,'','?userId=99#/'); window.dispatchEvent(new Event('hashchange'));});
    await panel.waitFor({state:'detached'});
    const trigger = page.getByRole('button', {name:'Bazaar settings', exact:true});
    await trigger.click();
    await page.getByRole('button', {name:'Close settings'}).click();
    await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<aside id="chatRoot"><button id="notes_panel_button">Notes</button></aside>'));
    await page.waitForSelector('#chatRoot > #tba-settings-button');
    assert.equal(await trigger.count(), 1);
    await page.evaluate(()=>{history.pushState(null,'','/item.php'); window.dispatchEvent(new Event('hashchange'));});
    await trigger.waitFor({state:'detached'});
    assert.equal(await page.locator('#tba-settings').count(),0);
    await page.close();
};
