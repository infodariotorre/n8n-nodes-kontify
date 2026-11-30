import type {
	IDataObject,
	IHookFunctions,
	ILoadOptionsFunctions,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { kontifyCall, kontifyList, kontifyRequest } from '../Kontify/GenericFunctions';
import { eventToItem, verifySignature } from '../Kontify/logica';
import { TRIGGERS } from './triggers';

export class KontifyTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Kontify Trigger',
		name: 'kontifyTrigger',
		icon: { light: 'file:kontify.svg', dark: 'file:kontify.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["event"]}}',
		description: 'Starts the workflow when something happens in Kontify (new transaction, invoice, due item…)',
		defaults: { name: 'Kontify Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'kontifyApi', required: true }],
		webhooks: [{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'webhook' }],
		properties: [
			{
				displayName:
					'Kontify can only send events to a public https address on port 443: your n8n must be reachable from the internet (n8n Cloud is).',
				name: 'notice',
				type: 'notice',
				default: '',
			},
			{
				displayName: 'Event',
				name: 'event',
				type: 'options',
				required: true,
				options: TRIGGERS.map((t) => ({ name: t.nome, value: t.chiave, description: t.descrizione })),
				default: 'new_transaction',
			},
			{
				displayName: 'Direction',
				name: 'direzione',
				type: 'options',
				displayOptions: { show: { event: ['new_due_item', 'due_item_overdue', 'due_item_settled', 'due_item_matched'] } },
				options: [
					{ name: 'Any', value: '' },
					{ name: 'Payable (Pagamento)', value: 'pagamento' },
					{ name: 'Receivable (Incasso)', value: 'incasso' },
				],
				default: '',
			},
			{
				displayName: 'Direction',
				name: 'direzioneFattura',
				type: 'options',
				displayOptions: { show: { event: ['new_invoice'] } },
				options: [
					{ name: 'Any', value: '' },
					{ name: 'Issued (Emessa)', value: 'emessa' },
					{ name: 'Received (Ricevuta)', value: 'ricevuta' },
				],
				default: '',
			},
			{
				displayName: 'Account Name or ID',
				name: 'conto_id',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getAccounts' },
				displayOptions: { show: { event: ['new_transaction'] } },
				default: '',
				description:
					'Only transactions of this account (empty = all). Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			{
				displayName: 'Include Test Events',
				name: 'includeTest',
				type: 'boolean',
				default: false,
				description:
					'Whether to also start the workflow when «Send test» is pressed in Kontify (the test event has example data)',
			},
		],
	};

	methods = {
		loadOptions: {
			async getAccounts(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const rows = await kontifyList(this, '/conti', {}, undefined);

				return [
					{ name: 'All Accounts', value: '' },
					...rows
						.filter((c) => !c.archiviato)
						.map((c) => ({ name: String(c.nome), value: String(c.id) }))
						.sort((a, b) => a.name.localeCompare(b.name)),
				];
			},
		},
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');

				if (typeof data.webhookId !== 'string') return false;

				const url = this.getNodeWebhookUrl('default');
				const body = await kontifyRequest(this, 'GET', '/webhook');
				const found = ((body.dati as IDataObject[]) ?? []).find((w) => w.id === data.webhookId);

				if (found && found.url === url && found.stato === 'attivo') return true;

				// gone, suspended or pointing elsewhere: forget it, n8n will call create()
				delete data.webhookId;
				delete data.webhookSecret;

				return false;
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const event = this.getNodeParameter('event') as string;
				const trigger = TRIGGERS.find((t) => t.chiave === event);

				if (!trigger) throw new NodeOperationError(this.getNode(), `Unknown event "${event}"`);

				const filtri: IDataObject = {};
				const direzione = event === 'new_invoice' ? this.getNodeParameter('direzioneFattura', '') : this.getNodeParameter('direzione', '');
				const conto = event === 'new_transaction' ? this.getNodeParameter('conto_id', '') : '';

				const allowed = trigger.filtri as readonly string[];

				if (allowed.some((f) => f.startsWith('direzione')) && direzione) filtri.direzione = direzione;
				if (allowed.includes('conto_id') && conto) filtri.conto_id = conto;

				const body = await kontifyRequest(this, 'POST', '/webhook', {
					body: {
						url: this.getNodeWebhookUrl('default'),
						eventi: [trigger.evento],
						filtri,
						descrizione: `n8n: ${trigger.nome}`,
					},
				});
				const dati = body.dati as IDataObject;
				const data = this.getWorkflowStaticData('node');

				data.webhookId = dati.id;
				data.webhookSecret = dati.segreto;

				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');

				if (typeof data.webhookId === 'string') {
					const response = await kontifyCall(this, 'DELETE', `/webhook/${encodeURIComponent(data.webhookId)}`);

					// 204, or a key that no longer works: in both cases there is nothing left to cancel from here
					if (response.statusCode >= 500) return false;
				}

				delete data.webhookId;
				delete data.webhookSecret;

				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const req = this.getRequestObject();
		const res = this.getResponseObject();
		const data = this.getWorkflowStaticData('node');
		const secret = typeof data.webhookSecret === 'string' ? data.webhookSecret : '';
		const raw = (req as unknown as { rawBody?: Buffer }).rawBody;
		const rawBody = raw ? raw.toString('utf8') : JSON.stringify(req.body ?? {});
		const signature = this.getHeaderData()['kontify-firma'] as string | undefined;

		if (!verifySignature(secret, signature, rawBody)) {
			res.status(401).json({ error: 'invalid signature' });

			return { noWebhookResponse: true };
		}

		const envelope = (this.getBodyData() ?? {}) as IDataObject;
		const trigger = TRIGGERS.find((t) => t.chiave === this.getNodeParameter('event'));
		const includeTest = this.getNodeParameter('includeTest', false) as boolean;
		const accepted = envelope.tipo === trigger?.evento || (includeTest && envelope.tipo === 'webhook.prova');

		if (!accepted) return { webhookResponse: { ok: true, ignored: true } };

		return { workflowData: [this.helpers.returnJsonArray([eventToItem(envelope) as IDataObject])] };
	}
}
