const assert = require('node:assert/strict');
const { shopUrl, contentUrl } = require('../static/navigation.js');
const base = 'http://127.0.0.1:8000/catalog.html?_content=1';
assert.equal(shopUrl('product.html?id=6#sizes', base), '/product.html?id=6#sizes');
assert.equal(shopUrl('/account.html?next=cart.html&_content=1', base), '/account.html?next=cart.html');
assert.equal(shopUrl('/', base), '/index.html');
assert.equal(contentUrl('/product.html?id=6#sizes', base), '/product.html?id=6&_content=1#sizes');
for (const bad of ['https://other.example/index.html', 'javascript:alert(1)', '/app.py', '/api/logout', 'http://user@127.0.0.1:8000/index.html']) {
  assert.equal(shopUrl(bad, base), null);
}
console.log('PASS: deep links, queries, anchors, content URLs and forbidden navigation targets.');
