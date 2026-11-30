import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

type Context = IExecuteFunctions | ILoadOptionsFunctions | IHookFunctions;

export interface KontifyResponse {
	statusCode: number;
	body: IDataObject;
}

interface KontifyError {
	codice?: string;
	messaggio?: string;
	campo?: string;
	id?: string;
	id_richiesta?: string;
}

async function baseUrl(ctx: Context): Promise<string> {
	const credentials = await ctx.getCredentials('kontifyApi');

	return String(credentials.baseUrl || 'https://app.kontify.it/api/v1').replace(/\/$/, '');
}

/**
 * One call to the Kontify API. Returns status and body without throwing, so callers can handle 409 «esiste_gia»
 * (find or create). Use `kontifyRequest` when any non-2xx should stop the node.
 */
export async function kontifyCall(
	ctx: Context,
	method: IHttpRequestMethods,
	path: string,
	options: { body?: IDataObject; qs?: IDataObject; idempotencyKey?: string } = {},
): Promise<KontifyResponse> {
	const request: IHttpRequestOptions = {
		method,
		url: `${await baseUrl(ctx)}${path}`,
		json: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
		headers: { Accept: 'application/json', 'User-Agent': 'n8n-nodes-kontify' },
	};

	if (options.body) request.body = options.body;
	if (options.qs) request.qs = options.qs;
	if (options.idempotencyKey) request.headers!['Idempotency-Key'] = options.idempotencyKey;

	const response = (await ctx.helpers.httpRequestWithAuthentication.call(ctx, 'kontifyApi', request)) as {
		statusCode: number;
		body: unknown;
	};

	const body = typeof response.body === 'object' && response.body !== null ? (response.body as IDataObject) : {};

	return { statusCode: response.statusCode, body };
}

export function kontifyError(ctx: Context, response: KontifyResponse, itemIndex?: number): NodeApiError {
	const errore = (response.body.errore ?? {}) as KontifyError;
	const message = errore.messaggio ?? `Kontify answered with HTTP ${response.statusCode}`;

	return new NodeApiError(ctx.getNode(), (response.body as JsonObject) ?? {}, {
		message: `${message}${errore.codice ? ` (${errore.codice})` : ''}`,
		description: errore.id_richiesta ? `Request id: ${errore.id_richiesta}` : undefined,
		httpCode: String(response.statusCode),
		itemIndex,
	});
}

/** A call that must succeed: returns the body, throws a readable NodeApiError otherwise. */
export async function kontifyRequest(
	ctx: Context,
	method: IHttpRequestMethods,
	path: string,
	options: { body?: IDataObject; qs?: IDataObject; idempotencyKey?: string; itemIndex?: number } = {},
): Promise<IDataObject> {
	const response = await kontifyCall(ctx, method, path, options);

	if (response.statusCode >= 200 && response.statusCode < 300) return response.body;

	throw kontifyError(ctx, response, options.itemIndex);
}

/** Follows `prossimo_cursore` until `limit` rows (or all rows when `limit` is undefined). */
export async function kontifyList(
	ctx: Context,
	path: string,
	qs: IDataObject,
	limit: number | undefined,
	itemIndex?: number,
): Promise<IDataObject[]> {
	const rows: IDataObject[] = [];
	let cursor: string | null = null;

	do {
		const pageSize = limit === undefined ? 100 : Math.min(100, limit - rows.length);
		const page = await kontifyRequest(ctx, 'GET', path, {
			qs: { ...qs, limite: pageSize, ...(cursor ? { cursore: cursor } : {}) },
			itemIndex,
		});

		rows.push(...((page.dati as IDataObject[]) ?? []));
		cursor = (page.prossimo_cursore as string | null) ?? null;
	} while (cursor && (limit === undefined || rows.length < limit));

	return limit === undefined ? rows : rows.slice(0, limit);
}
