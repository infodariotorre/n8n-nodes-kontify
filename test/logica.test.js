// Unit tests of the pure helpers (run after `npm run build`: they load dist/).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');

const { euroToCents, addEuroFields, eventToItem, verifySignature, compact, toDateOnly } = require('../dist/nodes/Kontify/logica.js');

test('euros become integer cents', () => {
	assert.equal(euroToCents('-45.90'), -4590);
	assert.equal(euroToCents('12,5'), 1250);
	assert.equal(euroToCents(0.1 + 0.2), 30);
	assert.equal(euroToCents('122'), 12200);
	assert.throws(() => euroToCents('0'), /zero/);
	assert.equal(euroToCents('0', { allowZero: true }), 0);
	assert.throws(() => euroToCents('abc'), /not a valid amount/);
	assert.throws(() => euroToCents(''), /not a valid amount/);
});

test('every cents field gets its _eur twin, also nested', () => {
	const out = addEuroFields({ importo: 12200, descrizione: 'x', scadenza: { residuo: 50, pagato: 0 }, righe: [{ totale: 1 }] });
	assert.equal(out.importo_eur, 122);
	assert.equal(out.scadenza.residuo_eur, 0.5);
	assert.equal(out.scadenza.pagato_eur, 0);
	assert.equal(out.righe[0].totale_eur, 0.01);
	assert.equal(out.descrizione_eur, undefined);
});

test('a trigger item is the event data plus where it came from', () => {
	const item = eventToItem({ id: 'evt_1', tipo: 'movimento.creato', creato_il: 't', azienda_id: 'a', dati: { id: 'm', importo: -500 } });
	assert.deepEqual(item, { id: 'm', importo: -500, importo_eur: -5, evento_id: 'evt_1', evento_tipo: 'movimento.creato', evento_creato_il: 't' });
});

test('signature: same algorithm as Kontify (t + "." + raw body), 5 minutes tolerance, constant time', () => {
	const secret = 'whsec_prova';
	const body = '{"id":"evt_1"}';
	const t = 1_800_000_000;
	const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
	const header = `t=${t},v1=${v1}`;

	assert.equal(verifySignature(secret, header, body, t + 10), true);
	assert.equal(verifySignature(secret, header, body + ' ', t + 10), false, 'body changed');
	assert.equal(verifySignature('whsec_altro', header, body, t + 10), false, 'other secret');
	assert.equal(verifySignature(secret, header, body, t + 301), false, 'too old');
	assert.equal(verifySignature(secret, undefined, body, t), false);
	assert.equal(verifySignature('', header, body, t), false, 'no secret stored = reject');
	assert.equal(verifySignature(secret, `t=${t},v1=zz`, body, t), false);
});

test('signature vector shared with the app (apps/web/lib/server/api/webhook.ts firmaWebhook)', () => {
	// firmaWebhook('whsec_prova', 1700000000, '{}') computed the same way
	const v1 = createHmac('sha256', 'whsec_prova').update('1700000000.{}').digest('hex');
	assert.equal(verifySignature('whsec_prova', `t=1700000000,v1=${v1}`, '{}', 1700000000), true);
});

test('compact drops empty values; dates are cut to YYYY-MM-DD', () => {
	assert.deepEqual(compact({ a: '', b: undefined, c: null, d: 0, e: 'x' }), { d: 0, e: 'x' });
	assert.equal(toDateOnly('2026-11-04T00:00:00.000+01:00'), '2026-11-04');
	assert.equal(toDateOnly(''), undefined);
	assert.throws(() => toDateOnly('04/11/2026'), /not a date/);
});
