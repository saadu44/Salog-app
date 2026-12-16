'use strict';
// Papers by e-mail (functions/storeMail.js): the sender itself. MOCKED: the e-mail service (fetch is a stand-in).
//   MAIL-1  off unless the server has BOTH a key and an address to send from
//   MAIL-2  one message, asked of the service with the key in its header and nowhere else; what the service says is passed on, never thrown
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createMailer } = require('../../storeMail');

describe('papers by e-mail: the sender', () => {
  it('MAIL-1: off unless the server has both a key and an address to send from', () => {
    const f = async () => ({ ok: true });
    for (const [key, from] of [['', ''], ['k', ''], ['', 'shop@example.com'], ['k', 'not-an-address'], ['   ', 'shop@example.com'], [undefined, undefined]]) assert.strictEqual(createMailer({ fetch: f, key, from }), null, `${key} / ${from}`);
    assert.strictEqual(createMailer({ key: 'k', from: 'shop@example.com' }), null, 'nothing to send with');
    assert.strictEqual(typeof createMailer({ fetch: f, key: 'k', from: 'shop@example.com' }), 'function');
  });
  it('MAIL-2: one message, asked of the service with the key in its header; what the service says is passed on, never thrown', async () => {
    const asked = []; let answer = { ok: true, status: 201, text: async () => '{}' };
    const logged = [];
    const send = createMailer({ fetch: async (url, init) => { asked.push({ url, init }); if (answer instanceof Error) throw answer; return answer; }, key: ' secret-key ', from: 'shop@example.com', log: { error: (...a) => logged.push(a.join(' ')) } });
    assert.deepStrictEqual(await send({ to: 'buyer@example.com', subject: 'Invoice INV-000001', html: '<p>hello</p>', text: 'hello', name: 'Salog Store Limited' }), { ok: true });
    const one = asked[0], body = JSON.parse(one.init.body);
    assert.deepStrictEqual([one.url, one.init.method, one.init.headers['api-key'], one.init.headers['content-type']], ['https://api.brevo.com/v3/smtp/email', 'POST', 'secret-key', 'application/json']);
    assert.deepStrictEqual(body, { sender: { name: 'Salog Store Limited', email: 'shop@example.com' }, to: [{ email: 'buyer@example.com' }], subject: 'Invoice INV-000001', htmlContent: '<p>hello</p>', textContent: 'hello' });
    assert.ok(!one.init.body.includes('secret-key') && !one.url.includes('secret-key'), 'the key is in the header alone');
    // not an address: the service is not asked
    for (const bad of ['', 'nobody', 'a@b', 'x@example.com,y@example.com', null]) assert.deepStrictEqual(await send({ to: bad, subject: 's', html: 'h' }), { ok: false, why: 'not an address' });
    assert.strictEqual(asked.length, 1);
    // refused by the service; the service not reached: said, not thrown - and the key is in neither the answer nor the log
    answer = { ok: false, status: 401, text: async () => '{"message":"Key not found"}' };
    assert.deepStrictEqual(await send({ to: 'buyer@example.com', subject: 's', html: 'h' }), { ok: false, why: 'the e-mail service answered 401' });
    answer = new Error('socket hang up');
    assert.deepStrictEqual(await send({ to: 'buyer@example.com', subject: 's', html: 'h' }), { ok: false, why: 'the e-mail service could not be reached' });
    assert.ok(logged.length === 2 && !logged.join(' ').includes('secret-key'));
  });
});
