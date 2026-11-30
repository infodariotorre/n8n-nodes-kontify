// The two nodes run inside a fake n8n context (no n8n server, no network): what they send to Kontify and what they
// give back. The fake records every HTTP request and answers from a script.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');

const { Kontify } = require('../dist/nodes/Kontify/Kontify.node.js');
const { KontifyTrigger } = require('../dist/nodes/KontifyTrigger/KontifyTrigger.node.js');

function contesto({ params, risposte, staticData = {}, webhook = {} }) {
	const richieste = [];
	const ctx = {
		richieste,
		staticData,
		getInputData: () => [{ json: {} }],
		// node: getNodeParameter(name, itemIndex, fallback) · trigger: getNodeParameter(name, fallback)
		getNodeParameter: (nome, secondo, terzo) => (nome in params ? params[nome] : typeof secondo === 'number' ? terzo : secondo),
		getCredentials: async () => ({ apiKey: 'ktf_prova_segreto', baseUrl: 'https://kontify.test/api/v1/' }),
		getNode: () => ({ name: 'Kontify', type: 'kontify', typeVersion: 1, parameters: {} }),
		continueOnFail: () => false,
		getWorkflowStaticData: () => staticData,
		getNodeWebhookUrl: () => 'https://n8n.esempio.it/webhook/abc/webhook',
		getRequestObject: () => ({ body: webhook.body, rawBody: Buffer.from(webhook.raw ?? '') }),
		getResponseObject: () => ({ status(c) { webhook.codice = c; return this; }, json(b) { webhook.risposta = b; return this; } }),
		getHeaderData: () => webhook.headers ?? {},
		getBodyData: () => webhook.body,
		helpers: {
			returnJsonArray: (a) => a.map((json) => ({ json })),
			httpRequestWithAuthentication: async (cred, opts) => {
				assert.equal(cred, 'kontifyApi');
				richieste.push(opts);
				const r = risposte.shift();
				assert.ok(r, `unexpected request ${opts.method} ${opts.url}`);
				return { statusCode: r[0], body: r[1] };
			},
		},
	};
	return ctx;
}

test('Create Transaction: euros → cents, date cut, empty extras dropped, _eur added', async () => {
	const ctx = contesto({
		params: { resource: 'transaction', operation: 'create', conto_id: 'c1', data_contabile: '2026-11-04T00:00:00.000+01:00', amount: '-45,90', descrizione: 'Caffè', additionalFields: { note: '', riferimento_esterno: 'ord-1' } },
		risposte: [[201, { dati: { id: 'm1', importo: -4590 } }]],
	});
	const [[out]] = await new Kontify().execute.call(ctx);

	assert.equal(ctx.richieste[0].method, 'POST');
	assert.equal(ctx.richieste[0].url, 'https://kontify.test/api/v1/movimenti');
	assert.deepEqual(ctx.richieste[0].body, { conto_id: 'c1', data_contabile: '2026-11-04', importo: -4590, descrizione: 'Caffè', riferimento_esterno: 'ord-1' });
	assert.deepEqual(out.json, { id: 'm1', importo: -4590, importo_eur: -45.9, gia_esistente: false });
});

test('Create Contact: 409 «esiste_gia» → returns the existing contact (find or create)', async () => {
	const ctx = contesto({
		params: { resource: 'contact', operation: 'create', nome: 'Rossi Srl', additionalFields: { partita_iva: '01234567897' } },
		risposte: [
			[409, { errore: { codice: 'esiste_gia', messaggio: 'Esiste già.', id: 'k9', id_richiesta: 'r' } }],
			[200, { dati: { id: 'k9', nome: 'Rossi Srl' } }],
		],
	});
	const [[out]] = await new Kontify().execute.call(ctx);

	assert.equal(ctx.richieste[1].url, 'https://kontify.test/api/v1/controparti/k9');
	assert.deepEqual(out.json, { id: 'k9', nome: 'Rossi Srl', gia_esistente: true });
});

test('Create Due Item: a negative amount is refused before calling Kontify', async () => {
	const ctx = contesto({
		params: { resource: 'dueItem', operation: 'create', direzione: 'incasso', descrizione: 'x', amount: '-10', data_scadenza: '2026-12-01', additionalFields: {} },
		risposte: [],
	});
	await assert.rejects(() => new Kontify().execute.call(ctx), /always positive/);
	assert.equal(ctx.richieste.length, 0);
});

test('Get Many: follows the cursor up to the limit, filters become API query', async () => {
	const ctx = contesto({
		params: { resource: 'transaction', operation: 'getAll', returnAll: false, limit: 3, filters: { cerca: 'affitto', importo_min: '-100', includi_annullati: false, dal: '2026-01-01T00:00:00Z' } },
		risposte: [
			[200, { dati: [{ id: '1' }, { id: '2' }], prossimo_cursore: 'abc' }],
			[200, { dati: [{ id: '3' }, { id: '4' }], prossimo_cursore: 'def' }],
		],
	});
	const [out] = await new Kontify().execute.call(ctx);

	assert.deepEqual(out.map((o) => o.json.id), ['1', '2', '3']);
	assert.deepEqual(ctx.richieste[0].qs, { cerca: 'affitto', importo_min: -10000, dal: '2026-01-01', limite: 3 });
	assert.deepEqual(ctx.richieste[1].qs, { cerca: 'affitto', importo_min: -10000, dal: '2026-01-01', limite: 1, cursore: 'abc' });
});

test('An API error becomes a readable n8n error with Kontify’s message', async () => {
	const ctx = contesto({
		params: { resource: 'transaction', operation: 'get', id: 'x' },
		risposte: [[403, { errore: { codice: 'scope_mancante', messaggio: 'La chiave non può leggere i conti.', id_richiesta: 'r1' } }]],
	});
	await assert.rejects(() => new Kontify().execute.call(ctx), /La chiave non può leggere i conti\. \(scope_mancante\)/);
});

test('Trigger create(): subscribes with the n8n URL, the event and its filter, keeps id and secret', async () => {
	const staticData = {};
	const ctx = contesto({
		params: { event: 'new_invoice', direzioneFattura: 'ricevuta' },
		risposte: [[201, { dati: { id: 'w1', segreto: 'whsec_x' } }]],
		staticData,
	});
	await new KontifyTrigger().webhookMethods.default.create.call(ctx);

	assert.deepEqual(ctx.richieste[0].body, {
		url: 'https://n8n.esempio.it/webhook/abc/webhook',
		eventi: ['documento.creato'],
		filtri: { direzione: 'ricevuta' },
		descrizione: 'n8n: New Invoice',
	});
	assert.deepEqual(staticData, { webhookId: 'w1', webhookSecret: 'whsec_x' });
});

test('Trigger checkExists()/delete(): finds its own active subscription, then cancels it', async () => {
	const staticData = { webhookId: 'w1', webhookSecret: 's' };
	const ctx = contesto({
		params: {},
		risposte: [
			[200, { dati: [{ id: 'w1', url: 'https://n8n.esempio.it/webhook/abc/webhook', stato: 'attivo' }] }],
			[204, {}],
		],
		staticData,
	});
	const trigger = new KontifyTrigger();

	assert.equal(await trigger.webhookMethods.default.checkExists.call(ctx), true);
	assert.equal(await trigger.webhookMethods.default.delete.call(ctx), true);
	assert.equal(ctx.richieste[1].method, 'DELETE');
	assert.equal(ctx.richieste[1].url, 'https://kontify.test/api/v1/webhook/w1');
	assert.deepEqual(staticData, {});
});

test('Trigger checkExists(): a suspended subscription is forgotten so n8n creates a new one', async () => {
	const staticData = { webhookId: 'w1', webhookSecret: 's' };
	const ctx = contesto({ params: {}, risposte: [[200, { dati: [{ id: 'w1', url: 'https://n8n.esempio.it/webhook/abc/webhook', stato: 'sospeso' }] }]], staticData });

	assert.equal(await new KontifyTrigger().webhookMethods.default.checkExists.call(ctx), false);
	assert.deepEqual(staticData, {});
});

function consegna(segreto, busta, t = Math.floor(Date.now() / 1000)) {
	const raw = JSON.stringify(busta);
	const v1 = createHmac('sha256', segreto).update(`${t}.${raw}`).digest('hex');
	return { body: busta, raw, headers: { 'kontify-firma': `t=${t},v1=${v1}` } };
}

const BUSTA = { id: 'evt_7', tipo: 'movimento.creato', creato_il: '2026-11-04T09:30:00Z', azienda_id: 'a', dati: { id: 'm1', importo: 12200 } };

test('Trigger webhook(): a signed event starts the workflow with the event data', async () => {
	const webhook = consegna('whsec_x', BUSTA);
	const ctx = contesto({ params: { event: 'new_transaction', includeTest: false }, risposte: [], staticData: { webhookSecret: 'whsec_x' }, webhook });
	const out = await new KontifyTrigger().webhook.call(ctx);

	assert.deepEqual(out.workflowData[0][0].json, { id: 'm1', importo: 12200, importo_eur: 122, evento_id: 'evt_7', evento_tipo: 'movimento.creato', evento_creato_il: '2026-11-04T09:30:00Z' });
});

test('Trigger webhook(): wrong signature → 401 and no workflow', async () => {
	const webhook = consegna('whsec_ALTRO', BUSTA);
	const ctx = contesto({ params: { event: 'new_transaction' }, risposte: [], staticData: { webhookSecret: 'whsec_x' }, webhook });
	const out = await new KontifyTrigger().webhook.call(ctx);

	assert.equal(webhook.codice, 401);
	assert.deepEqual(out, { noWebhookResponse: true });
});

test('Trigger webhook(): another event type, or a test event without «Include Test Events», is ignored', async () => {
	for (const [tipo, includeTest, parte] of [['documento.creato', false, false], ['webhook.prova', false, false], ['webhook.prova', true, true]]) {
		const webhook = consegna('whsec_x', { ...BUSTA, tipo });
		const ctx = contesto({ params: { event: 'new_transaction', includeTest }, risposte: [], staticData: { webhookSecret: 'whsec_x' }, webhook });
		const out = await new KontifyTrigger().webhook.call(ctx);

		assert.equal(Boolean(out.workflowData), parte, `${tipo} includeTest=${includeTest}`);
	}
});
