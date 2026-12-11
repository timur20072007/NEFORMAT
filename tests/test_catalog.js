const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const context = vm.createContext({});
const source = fs.readFileSync(path.join(__dirname, '../static/script.js'), 'utf8');
vm.runInContext(source.replace('const ready = startSite();', ''), context);
const items = [
  { id: 1, name: 'A', category: 'Футболки', sizes: ['S'], price: 0 },
  { id: 2, name: 'B', category: 'Футболки', sizes: ['M'], price: 1000 },
  { id: 3, name: 'C', category: 'Куртки', sizes: ['M'], price: 2000 },
  { id: 4, name: 'D', category: 'Куртки', sizes: ['L'], price: 3000 },
];
function filtered(values) {
  return Array.from(context.filterProducts(items, { search: '', category: '', size: '', min_price: '', price: '', sort: '', ...values }), item => item.id);
}
assert.deepEqual(filtered({ min_price: '1000', price: '2000' }), [2, 3], 'both price boundaries must be inclusive');
assert.deepEqual(filtered({ min_price: '2000' }), [3, 4], 'minimum-only price filter');
assert.deepEqual(filtered({ price: '1000' }), [1, 2], 'maximum-only price filter');
assert.deepEqual(filtered({ min_price: '0', price: '0' }), [1], 'zero is a valid price boundary');
assert.deepEqual(filtered({ min_price: '3000', price: '1000' }), [], 'reversed range must never match products');
assert.deepEqual(filtered({ min_price: '1000', size: 'M', category: 'Футболки' }), [2]);
assert.deepEqual(filtered({ min_price: '1000', sort: 'price-desc' }), [4, 3, 2]);
assert.deepEqual(filtered({}), [1, 2, 3, 4], 'cleared filters restore all products');
console.log('PASS: inclusive price range, optional bounds, zero, combined filters and sorting.');
