const assert = require('node:assert/strict');
const path = require('node:path');
module.exports = async function testOverview(browser, mobile) {
    const page = await browser.newPage({ viewport: {width: mobile ? 390 : 1280, height: 800} });
    const listings = [{price: 500, quantity: 3, market_price: 250}, {price: 95, quantity: 2, market_price: 100},
        {price: 90, quantity: 1, market_price: 100}, {price: 50, quantity: 4, market_price: 0}];
    const html = '<div id="bazaarRoot"><a href="#/add">Add items</a><a href="#/manage">Manage items</a><a href="profiles.php?XID=12">Your Profile</a><div data-testid="item"><div data-testid="price">$500<div class="rates___x high___x">100%</div></div><span data-testid="amount-value">3</span></div></div>';
    await page.route('https://www.torn.com/**', route => route.fulfill({contentType:'text/html', body:html}));
    await page.goto('https://www.torn.com/bazaar.php#/');
    await page.evaluate(items => {
        window.GM_getValue = () => ({key:'test',enabled:false,ownId:12});
        window.GM_xmlhttpRequest = req => {
            window.requests = (window.requests || 0) + 1;
            req.onload({status:200,responseText:JSON.stringify(window.testError ? {error:{code:16}} : {bazaar:{items:window.empty ? [] : items}})});
        };
    }, listings);
    await page.addScriptTag({path:path.join(__dirname,'../../bazaar-helper.user.js')});
    const panel = page.locator('#tba-overview');
    await panel.waitFor();
    assert.match(await panel.innerText(), /Loaded stock subtotal · \$1,500/);
    await panel.getByRole('button').click();
    await page.waitForFunction(()=>document.querySelector('#tba-overview').textContent.includes('$1,980'));
    assert.match(await panel.innerText(), /1 above · 1 below · 1 within 5%.*1 unassessed/);
    await page.evaluate(()=>window.empty=true);
    await panel.getByRole('button').click();
    await page.getByText('Your bazaar is empty.').waitFor();
    await page.evaluate(()=>window.testError=true);
    await panel.getByRole('button').click();
    await page.waitForFunction(()=>document.querySelector('#tba-overview').textContent.includes('Full inventory unavailable'));
    await page.evaluate(()=>{history.replaceState(null,'','?userId=99#/'); window.dispatchEvent(new Event('hashchange'));});
    await panel.waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>window.requests),3);
    await page.close();
};
