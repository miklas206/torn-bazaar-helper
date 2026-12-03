const {test} = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/model.js'), 'utf8') + '\nglobalThis.model = BazaarModel;', context);
const model = context.model, plain = value => JSON.parse(JSON.stringify(value));
test('reserve 50 out of 83 is shared once across variants', () => {
    assert.deepEqual(plain(model.allocate([{available:30},{available:53}], {mode:'reserve',keep:50})), [30,3]);
    assert.deepEqual(plain(model.allocate([{available:30,manual:true,quantity:25},{available:53}], {mode:'reserve',keep:50})), [null,8]);
});
test('manual deselection and quantity consume or preserve the shared budget', () => {
    assert.deepEqual(plain(model.allocate([{available:30,manual:true,quantity:0},{available:53}], {mode:'reserve',keep:50})), [null,33]);
    assert.deepEqual(plain(model.allocate([{available:30,manual:true,quantity:40},{available:53}], {mode:'reserve',keep:50})), [null,0]);
});
test('all uses everything, manual keeps fields, reserve above stock gives zero', () => {
    assert.deepEqual(plain(model.allocate([{available:2},{available:4}], {mode:'all',keep:50})), [2,4]);
    assert.deepEqual(plain(model.allocate([{available:2}], {mode:'manual',keep:0})), [null]);
    assert.deepEqual(plain(model.allocate([{available:2}], {mode:'reserve',keep:50})), [0]);
});
test('lowest other seller minus $1, respecting store sell value', () => {
    const listings = [{player_id:123,price:1,quantity:100},{player_id:456,price:1000,quantity:100},{player_id:789,price:800,quantity:0}];
    assert.equal(model.price({item_id:1,listings}, {id:1,sell_price:60},123),999);
    assert.equal(model.price({listings}, {id:1,sell_price:1200},123),1200);
});
test('invalid, anonymous, foreign-item and own-only offers cannot set a price', () => {
    for (const listings of [[],[{player_id:123,price:1000}],[{price:1000}],[{player_id:456,price:1.5}]])
        assert.throws(()=>model.price({listings},{id:1},123));
    assert.throws(()=>model.price({item_id:2,listings:[{player_id:456,price:1000}]},{id:1},123));
    assert.throws(()=>model.price({listings:[{player_id:456,price:1000}]},{id:1},0));
});
test('read only whole quantities and normalize native name suffixes', () => {
    assert.equal(model.integer('1,234'),1234);assert.equal(model.integer('1.5'),0);assert.equal(model.integer('-5'),0);
    assert.equal(model.cleanName('Bag of Bon Bons ×117'),'bag of bon bons');
});
test('matching, undercut and loss protection', () => {
    const data = {listings:[{player_id:456,price:200}]}, item = {market_value:301};
    assert.equal(model.price(data,item,123,{undercut:0,floor:0}),200);
    assert.equal(model.price(data,item,123,{undercut:25,floor:0}),175);
    assert.equal(model.price(data,item,123,{undercut:25,floor:90}),271);
    assert.throws(()=>model.price(data,{},123,{floor:90}),/Market value unavailable/);
});
