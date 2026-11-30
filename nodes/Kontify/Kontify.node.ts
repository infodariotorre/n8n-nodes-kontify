import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodeProperties,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { kontifyCall, kontifyError, kontifyList, kontifyRequest } from './GenericFunctions';
import { addEuroFields, compact, euroToCents, toDateOnly } from './logica';

/*
 * Programmatic style (not declarative) because: «Create Contact» is a find-or-create that needs a second call when
 * Kontify answers 409 «esiste_gia»; amounts are converted from euros to cents and every answer gets `<field>_eur`;
 * «Get Many» follows Kontify's opaque cursor.
 */

const show = (resource: string, operation: string[]) => ({ show: { resource: [resource], operation } });

const returnAllAndLimit = (resource: string): INodeProperties[] => [
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		displayOptions: show(resource, ['getAll']),
		default: false,
		description: 'Whether to return all results or only up to a given limit',
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		displayOptions: { show: { resource: [resource], operation: ['getAll'], returnAll: [false] } },
		typeOptions: { minValue: 1 },
		default: 50,
		description: 'Max number of results to return',
	},
];

const idField = (resource: string, label: string): INodeProperties => ({
	displayName: `${label} ID`,
	name: 'id',
	type: 'string',
	required: true,
	displayOptions: show(resource, ['get']),
	default: '',
});

const updatedAfter: INodeProperties = {
	displayName: 'Changed After',
	name: 'aggiornato_dopo',
	type: 'dateTime',
	default: '',
	description: 'Only records created or changed after this moment',
};

const RECEIVABLE_PAYABLE = [
	{ name: 'Receivable (Incasso)', value: 'incasso' },
	{ name: 'Payable (Pagamento)', value: 'pagamento' },
];

export class Kontify implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Kontify',
		name: 'kontify',
		icon: { light: 'file:kontify.svg', dark: 'file:kontify.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Read and record transactions, due items, invoices and contacts in Kontify',
		defaults: { name: 'Kontify' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'kontifyApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Account', value: 'account' },
					{ name: 'Category', value: 'category' },
					{ name: 'Contact', value: 'contact' },
					{ name: 'Due Item', value: 'dueItem' },
					{ name: 'Invoice', value: 'invoice' },
					{ name: 'Transaction', value: 'transaction' },
				],
				default: 'transaction',
			},

			// ---------------------------------------------------------------- operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['transaction'] } },
				options: [
					{ name: 'Create', value: 'create', action: 'Create transaction', description: 'Record a transaction on a manual account' },
					{ name: 'Get', value: 'get', action: 'Get a transaction' },
					{ name: 'Get Many', value: 'getAll', action: 'Get many transactions', description: 'Find transactions by text, account, dates or amount' },
				],
				default: 'create',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['dueItem'] } },
				options: [
					{ name: 'Create', value: 'create', action: 'Create due item', description: 'Create money to collect or to pay by a date' },
					{ name: 'Get', value: 'get', action: 'Get a due item' },
					{ name: 'Get Many', value: 'getAll', action: 'Get many due items', description: 'Find due items by direction, status, dates or contact' },
				],
				default: 'create',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['contact'] } },
				options: [
					{ name: 'Create', value: 'create', action: 'Create contact', description: 'Create a customer or supplier, or return the one with the same VAT number' },
					{ name: 'Get', value: 'get', action: 'Get a contact' },
					{ name: 'Get Many', value: 'getAll', action: 'Get many contacts', description: 'Find customers and suppliers by VAT number or name' },
				],
				default: 'create',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['invoice'] } },
				options: [
					{ name: 'Get', value: 'get', action: 'Get an invoice' },
					{ name: 'Get Many', value: 'getAll', action: 'Get many invoices' },
				],
				default: 'getAll',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['account'] } },
				options: [
					{ name: 'Get', value: 'get', action: 'Get an account' },
					{ name: 'Get Many', value: 'getAll', action: 'Get many accounts' },
				],
				default: 'getAll',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['category'] } },
				options: [{ name: 'Get Many', value: 'getAll', action: 'Get many categories' }],
				default: 'getAll',
			},

			// ---------------------------------------------------------------- get by id
			idField('transaction', 'Transaction'),
			idField('dueItem', 'Due Item'),
			idField('contact', 'Contact'),
			idField('invoice', 'Invoice'),
			idField('account', 'Account'),

			// ---------------------------------------------------------------- transaction: create
			{
				displayName: 'Account Name or ID',
				name: 'conto_id',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getManualAccounts' },
				required: true,
				displayOptions: show('transaction', ['create']),
				default: '',
				description:
					'A manual account (bank-connected and archived accounts are not accepted). Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			{
				displayName: 'Date',
				name: 'data_contabile',
				type: 'dateTime',
				required: true,
				displayOptions: show('transaction', ['create']),
				default: '',
			},
			{
				displayName: 'Amount (EUR)',
				name: 'amount',
				type: 'string',
				required: true,
				displayOptions: show('transaction', ['create']),
				default: '',
				placeholder: '-45.90',
				description: 'In euros, with the sign: positive for money in, negative for money out. Never zero.',
			},
			{
				displayName: 'Description',
				name: 'descrizione',
				type: 'string',
				required: true,
				displayOptions: show('transaction', ['create']),
				default: '',
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				displayOptions: show('transaction', ['create']),
				default: {},
				options: [
					{
						displayName: 'Category Name or ID',
						name: 'categoria_id',
						type: 'options',
						typeOptions: { loadOptionsMethod: 'getCategories' },
						default: '',
						description:
							'If empty, the company’s automatic rules may choose one. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
					},
					{ displayName: 'Counterparty Name', name: 'controparte_nome', type: 'string', default: '' },
					{
						displayName: 'External Reference',
						name: 'riferimento_esterno',
						type: 'string',
						default: '',
						description:
							'Your own unique ID. If a transaction with this reference already exists, the node returns it instead of creating a duplicate.',
					},
					{ displayName: 'Notes', name: 'note', type: 'string', typeOptions: { rows: 3 }, default: '' },
					{
						displayName: 'Type',
						name: 'tipo',
						type: 'options',
						options: [
							{ name: 'Bank Transfer (Bonifico)', value: 'bonifico' },
							{ name: 'Card (Carta)', value: 'carta' },
							{ name: 'Cash (Contanti)', value: 'contanti' },
							{ name: 'Cheque (Assegno)', value: 'assegno' },
							{ name: 'Deposit (Versamento)', value: 'versamento' },
							{ name: 'Direct Debit (Addebito Diretto)', value: 'addebito_diretto' },
							{ name: 'F24', value: 'f24' },
							{ name: 'Fees (Commissioni)', value: 'commissioni' },
							{ name: 'Internal Transfer (Giroconto)', value: 'giroconto' },
							{ name: 'Other (Altro)', value: 'altro' },
							{ name: 'RiBa', value: 'riba' },
							{ name: 'Withdrawal (Prelievo)', value: 'prelievo' },
						],
						default: 'bonifico',
						description: 'If not set, it is guessed from the description',
					},
					{ displayName: 'Value Date', name: 'data_valuta', type: 'dateTime', default: '' },
				],
			},

			// ---------------------------------------------------------------- transaction: get many
			...returnAllAndLimit('transaction'),
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				displayOptions: show('transaction', ['getAll']),
				default: {},
				options: [
					{
						displayName: 'Account Name or ID',
						name: 'conto_id',
						type: 'options',
						typeOptions: { loadOptionsMethod: 'getAccounts' },
						default: '',
						description:
							'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
					},
					updatedAfter,
					{ displayName: 'From Date', name: 'dal', type: 'dateTime', default: '' },
					{ displayName: 'Include Cancelled', name: 'includi_annullati', type: 'boolean', default: false, description: 'Whether to include cancelled transactions' },
					{ displayName: 'Max Amount (EUR)', name: 'importo_max', type: 'string', default: '', description: 'With the sign: outgoing amounts are negative' },
					{ displayName: 'Min Amount (EUR)', name: 'importo_min', type: 'string', default: '', description: 'With the sign: outgoing amounts are negative' },
					{ displayName: 'Search', name: 'cerca', type: 'string', default: '', description: 'Words to find in the description and the counterparty' },
					{ displayName: 'To Date', name: 'al', type: 'dateTime', default: '' },
				],
			},

			// ---------------------------------------------------------------- due item: create
			{
				displayName: 'Direction',
				name: 'direzione',
				type: 'options',
				required: true,
				displayOptions: show('dueItem', ['create']),
				options: RECEIVABLE_PAYABLE,
				default: 'incasso',
			},
			{
				displayName: 'Description',
				name: 'descrizione',
				type: 'string',
				required: true,
				displayOptions: show('dueItem', ['create']),
				default: '',
			},
			{
				displayName: 'Amount (EUR)',
				name: 'amount',
				type: 'string',
				required: true,
				displayOptions: show('dueItem', ['create']),
				default: '',
				placeholder: '122.00',
				description: 'In euros, always positive: the direction says if it is to collect or to pay',
			},
			{
				displayName: 'Due Date',
				name: 'data_scadenza',
				type: 'dateTime',
				required: true,
				displayOptions: show('dueItem', ['create']),
				default: '',
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				displayOptions: show('dueItem', ['create']),
				default: {},
				options: [
					{
						displayName: 'Category Name or ID',
						name: 'categoria_id',
						type: 'options',
						typeOptions: { loadOptionsMethod: 'getCategories' },
						default: '',
						description:
							'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
					},
					{ displayName: 'Contact ID', name: 'controparte_id', type: 'string', default: '', description: 'Use «Contact → Create» first to get it' },
					{
						displayName: 'Expected Account Name or ID',
						name: 'conto_previsto_id',
						type: 'options',
						typeOptions: { loadOptionsMethod: 'getAccounts' },
						default: '',
						description:
							'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
					},
					{
						displayName: 'External Reference',
						name: 'riferimento_esterno',
						type: 'string',
						default: '',
						description:
							'Your own unique ID. If a due item with this reference already exists, the node returns it instead of creating a duplicate.',
					},
					{
						displayName: 'Method',
						name: 'modalita',
						type: 'options',
						options: [
							{ name: 'Bank Transfer (Bonifico)', value: 'bonifico' },
							{ name: 'Card (Carta)', value: 'carta' },
							{ name: 'Cash (Contanti)', value: 'contanti' },
							{ name: 'Cheque (Assegno)', value: 'assegno' },
							{ name: 'F24', value: 'f24' },
							{ name: 'Other (Altro)', value: 'altro' },
							{ name: 'Payment Slip (Bollettino)', value: 'bollettino' },
							{ name: 'RiBa', value: 'riba' },
							{ name: 'SEPA Direct Debit (SDD)', value: 'sdd' },
							{ name: 'Tax Credit (Credito Imposta)', value: 'credito_imposta' },
						],
						default: 'bonifico',
					},
					{ displayName: 'Notes', name: 'note', type: 'string', typeOptions: { rows: 3 }, default: '' },
				],
			},

			// ---------------------------------------------------------------- due item: get many
			...returnAllAndLimit('dueItem'),
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				displayOptions: show('dueItem', ['getAll']),
				default: {},
				options: [
					updatedAfter,
					{ displayName: 'Contact ID', name: 'controparte_id', type: 'string', default: '' },
					{ displayName: 'Direction', name: 'direzione', type: 'options', options: RECEIVABLE_PAYABLE, default: 'incasso' },
					{ displayName: 'From Due Date', name: 'dal', type: 'dateTime', default: '' },
					{ displayName: 'Include Cancelled', name: 'includi_annullati', type: 'boolean', default: false, description: 'Whether to include cancelled due items' },
					{ displayName: 'Invoice ID', name: 'documento_id', type: 'string', default: '' },
					{ displayName: 'Overdue Only', name: 'scadute', type: 'boolean', default: true, description: 'Whether to return only items past their due date and not settled' },
					{
						displayName: 'Status',
						name: 'stato',
						type: 'options',
						options: [
							{ name: 'Cancelled (Annullata)', value: 'annullata' },
							{ name: 'Open (Aperta)', value: 'aperta' },
							{ name: 'Partly Settled (Parziale)', value: 'parziale' },
							{ name: 'Settled (Saldata)', value: 'saldata' },
						],
						default: 'aperta',
					},
					{ displayName: 'To Due Date', name: 'al', type: 'dateTime', default: '' },
				],
			},

			// ---------------------------------------------------------------- contact: create
			{
				displayName: 'Name',
				name: 'nome',
				type: 'string',
				required: true,
				displayOptions: show('contact', ['create']),
				default: '',
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				displayOptions: show('contact', ['create']),
				default: {},
				options: [
					{ displayName: 'Address', name: 'indirizzo', type: 'string', default: '' },
					{ displayName: 'City', name: 'citta', type: 'string', default: '' },
					{ displayName: 'Country Code', name: 'paese', type: 'string', default: 'IT', description: 'Two letters, e.g. IT' },
					{ displayName: 'Email', name: 'email', type: 'string', placeholder: 'name@email.com', default: '' },
					{ displayName: 'Postal Code', name: 'cap', type: 'string', default: '' },
					{ displayName: 'Province', name: 'provincia', type: 'string', default: '', description: 'Two letters, e.g. TO' },
					{ displayName: 'Tax Code', name: 'codice_fiscale', type: 'string', default: '' },
					{
						displayName: 'Type',
						name: 'tipo',
						type: 'options',
						options: [
							{ name: 'Company (Azienda)', value: 'azienda' },
							{ name: 'Person (Persona)', value: 'persona' },
							{ name: 'Professional (Professionista)', value: 'professionista' },
							{ name: 'Public Body (PA)', value: 'pa' },
						],
						default: 'azienda',
					},
					{
						displayName: 'VAT Number',
						name: 'partita_iva',
						type: 'string',
						default: '',
						description: 'If a contact with this VAT number exists, it is returned instead of creating a new one',
					},
				],
			},

			// ---------------------------------------------------------------- contact: get many
			...returnAllAndLimit('contact'),
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				displayOptions: show('contact', ['getAll']),
				default: {},
				options: [
					updatedAfter,
					{ displayName: 'Search', name: 'cerca', type: 'string', default: '', description: 'Words to find in the name, VAT number and tax code' },
					{ displayName: 'VAT Number', name: 'partita_iva', type: 'string', default: '' },
				],
			},

			// ---------------------------------------------------------------- invoice: get many
			...returnAllAndLimit('invoice'),
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				displayOptions: show('invoice', ['getAll']),
				default: {},
				options: [
					updatedAfter,
					{ displayName: 'Contact ID', name: 'controparte_id', type: 'string', default: '' },
					{
						displayName: 'Direction',
						name: 'direzione',
						type: 'options',
						options: [
							{ name: 'Issued (Emessa)', value: 'emessa' },
							{ name: 'Received (Ricevuta)', value: 'ricevuta' },
						],
						default: 'emessa',
					},
					{ displayName: 'From Date', name: 'dal', type: 'dateTime', default: '' },
					{ displayName: 'To Date', name: 'al', type: 'dateTime', default: '' },
				],
			},

			// ---------------------------------------------------------------- account / category: get many
			...returnAllAndLimit('account'),
			...returnAllAndLimit('category'),
		],
	};

	methods = {
		loadOptions: {
			async getAccounts(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const rows = await kontifyList(this, '/conti', {}, undefined);

				return rows
					.filter((c) => !c.archiviato)
					.map((c) => ({ name: String(c.nome), value: String(c.id) }))
					.sort((a, b) => a.name.localeCompare(b.name));
			},
			async getManualAccounts(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const rows = await kontifyList(this, '/conti', {}, undefined);

				return rows
					.filter((c) => !c.archiviato && !c.collegato)
					.map((c) => ({ name: String(c.nome), value: String(c.id) }))
					.sort((a, b) => a.name.localeCompare(b.name));
			},
			async getCategories(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const rows = await kontifyList(this, '/categorie', {}, undefined);

				return rows
					.filter((c) => !c.archiviata)
					.map((c) => ({ name: String(c.nome), value: String(c.id) }))
					.sort((a, b) => a.name.localeCompare(b.name));
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		const PATHS: Record<string, string> = {
			account: '/conti',
			category: '/categorie',
			contact: '/controparti',
			dueItem: '/scadenze',
			invoice: '/documenti',
			transaction: '/movimenti',
		};

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				const path = PATHS[resource];
				let results: IDataObject[] = [];

				if (operation === 'get') {
					const id = encodeURIComponent((this.getNodeParameter('id', i) as string).trim());
					const body = await kontifyRequest(this, 'GET', `${path}/${id}`, { itemIndex: i });

					results = [body.dati as IDataObject];
				} else if (operation === 'getAll') {
					const returnAll = this.getNodeParameter('returnAll', i) as boolean;
					const limit = returnAll ? undefined : (this.getNodeParameter('limit', i) as number);
					const filters =
						resource === 'account' || resource === 'category'
							? {}
							: (this.getNodeParameter('filters', i, {}) as IDataObject);

					results = await kontifyList(this, path, listQuery(filters), limit, i);
				} else if (operation === 'create') {
					results = [await create.call(this, resource, path, i)];
				} else {
					throw new NodeOperationError(this.getNode(), `Unknown operation "${operation}"`, { itemIndex: i });
				}

				for (const row of results) {
					returnData.push({ json: addEuroFields(row), pairedItem: { item: i } });
				}
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}

				if (error instanceof NodeApiError || error instanceof NodeOperationError) {
					throw new NodeOperationError(this.getNode(), error, { itemIndex: i, description: error.description ?? undefined });
				}

				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}

		return [returnData];
	}
}

/** Filters from the UI → query string the API accepts (dates as YYYY-MM-DD, euros as cents, instants as ISO). */
function listQuery(filters: IDataObject): IDataObject {
	const qs: IDataObject = {};

	for (const [key, value] of Object.entries(filters)) {
		if (value === '' || value === undefined || value === null) continue;

		if (key === 'dal' || key === 'al') qs[key] = toDateOnly(value);
		else if (key === 'importo_min' || key === 'importo_max') qs[key] = euroToCents(value, { allowZero: true });
		else if (key === 'aggiornato_dopo') qs[key] = new Date(String(value)).toISOString();
		else if (typeof value === 'boolean') qs[key] = value ? 'true' : 'false';
		else qs[key] = value;
	}

	// «Overdue only» switched off means «don't filter», not «only the ones not overdue»
	if (qs.scadute === 'false') delete qs.scadute;
	if (qs.includi_annullati === 'false') delete qs.includi_annullati;

	return qs;
}

async function create(this: IExecuteFunctions, resource: string, path: string, i: number): Promise<IDataObject> {
	const extra = this.getNodeParameter('additionalFields', i, {}) as IDataObject;
	let body: IDataObject;

	if (resource === 'transaction') {
		body = compact({
			conto_id: this.getNodeParameter('conto_id', i) as string,
			data_contabile: toDateOnly(this.getNodeParameter('data_contabile', i)),
			importo: euroToCents(this.getNodeParameter('amount', i)),
			descrizione: this.getNodeParameter('descrizione', i) as string,
			...extra,
			data_valuta: toDateOnly(extra.data_valuta),
		}) as IDataObject;
	} else if (resource === 'dueItem') {
		const importo = euroToCents(this.getNodeParameter('amount', i));

		if (importo < 0) throw new NodeOperationError(this.getNode(), 'The amount of a due item is always positive: the direction says if it is to collect or to pay.', { itemIndex: i });

		body = compact({
			direzione: this.getNodeParameter('direzione', i) as string,
			descrizione: this.getNodeParameter('descrizione', i) as string,
			importo,
			data_scadenza: toDateOnly(this.getNodeParameter('data_scadenza', i)),
			...extra,
		}) as IDataObject;
	} else if (resource === 'contact') {
		body = compact({ nome: this.getNodeParameter('nome', i) as string, ...extra }) as IDataObject;
	} else {
		throw new NodeOperationError(this.getNode(), `"${resource}" cannot be created`, { itemIndex: i });
	}

	const response = await kontifyCall(this, 'POST', path, { body });

	if (response.statusCode >= 200 && response.statusCode < 300) {
		return { ...(response.body.dati as IDataObject), gia_esistente: false };
	}

	// find or create: Kontify says it already exists and gives its id → return that one
	const errore = (response.body.errore ?? {}) as IDataObject;

	if (response.statusCode === 409 && errore.codice === 'esiste_gia' && typeof errore.id === 'string') {
		const existing = await kontifyRequest(this, 'GET', `${path}/${encodeURIComponent(errore.id)}`, { itemIndex: i });

		return { ...(existing.dati as IDataObject), gia_esistente: true };
	}

	throw kontifyError(this, response, i);
}
