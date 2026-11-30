/**
 * Pure helpers shared by the Kontify node and the Kontify Trigger node (no n8n imports, so they are unit-tested
 * with node:test). Kontify's API speaks integer cents; the node speaks euros to people and adds `<field>_eur`
 * next to every cents field it returns (the same rule as the Zapier and Make apps: see ../../../catalogo.json).
 */
import { createHmac, timingSafeEqual } from 'crypto';

export const CENTS_FIELDS = [
	'importo',
	'pagato',
	'residuo',
	'imponibile',
	'iva',
	'ritenuta',
	'totale',
	'saldo',
	'saldo_iniziale',
] as const;

export type JsonObject = { [key: string]: unknown };

const isObject = (v: unknown): v is JsonObject =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

/** Euros typed by a person (number or "12,50" / "12.50") → integer cents. Throws on empty, NaN or (if required) zero. */
export function euroToCents(value: unknown, options: { allowZero?: boolean } = {}): number {
	const text = typeof value === 'number' ? String(value) : String(value ?? '').trim().replace(',', '.');

	if (text === '' || !/^-?\d+(\.\d+)?$/.test(text)) {
		throw new Error(`"${String(value)}" is not a valid amount in euros (example: 45.90 or -45.90).`);
	}

	const cents = Math.round(Number(text) * 100);

	if (!Number.isSafeInteger(cents)) throw new Error(`"${String(value)}" is too large.`);
	if (cents === 0 && !options.allowZero) throw new Error('The amount cannot be zero.');

	return cents;
}

/** Adds `<field>_eur` next to every cents field, also inside nested objects (e.g. an abbinamento's scadenza). */
export function addEuroFields<T>(value: T): T {
	if (Array.isArray(value)) return value.map((v) => addEuroFields(v)) as unknown as T;
	if (!isObject(value)) return value;

	const out: JsonObject = {};

	for (const [key, v] of Object.entries(value)) {
		out[key] = addEuroFields(v);

		if ((CENTS_FIELDS as readonly string[]).includes(key) && typeof v === 'number') {
			out[`${key}_eur`] = v / 100;
		}
	}

	return out as T;
}

/** The object a trigger emits: the event's `dati`, plus where it came from. */
export function eventToItem(envelope: JsonObject): JsonObject {
	const dati = isObject(envelope.dati) ? envelope.dati : {};

	return addEuroFields({
		...dati,
		evento_id: envelope.id ?? null,
		evento_tipo: envelope.tipo ?? null,
		evento_creato_il: envelope.creato_il ?? null,
	});
}

export const SIGNATURE_TOLERANCE_SECONDS = 300;

/**
 * Checks `Kontify-Firma: t=<unix>,v1=<hex>` where v1 = HMAC-SHA256(secret, t + "." + raw body).
 * Rejects timestamps older/newer than 5 minutes; compares in constant time.
 */
export function verifySignature(
	secret: string,
	header: string | undefined,
	rawBody: string,
	nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
	if (!secret || !header) return false;

	const parts: Record<string, string> = {};

	for (const piece of header.split(',')) {
		const [k, ...rest] = piece.trim().split('=');

		if (k) parts[k] = rest.join('=');
	}

	const t = Number(parts.t);
	const v1 = parts.v1 ?? '';

	if (!Number.isInteger(t) || !/^[0-9a-f]{64}$/i.test(v1)) return false;
	if (Math.abs(nowSeconds - t) > SIGNATURE_TOLERANCE_SECONDS) return false;

	const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`, 'utf8').digest();
	const received = Buffer.from(v1, 'hex');

	return expected.length === received.length && timingSafeEqual(expected, received);
}

/** Drops empty optional values so the API (which is strict) never receives "" or undefined. */
export function compact(obj: JsonObject): JsonObject {
	const out: JsonObject = {};

	for (const [k, v] of Object.entries(obj)) {
		if (v === undefined || v === null || v === '') continue;
		out[k] = v;
	}

	return out;
}

/** "2026-11-04T00:00:00.000+01:00" or a Date-ish string from n8n's date picker → "2026-11-04". */
export function toDateOnly(value: unknown): string | undefined {
	if (value === undefined || value === null || value === '') return undefined;

	const text = String(value).trim();
	const match = /^(\d{4}-\d{2}-\d{2})/.exec(text);

	if (!match) throw new Error(`"${text}" is not a date (use YYYY-MM-DD).`);

	return match[1];
}
