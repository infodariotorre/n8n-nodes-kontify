/** The triggers of ../../../catalogo.json (a unit test checks they match). */
export const TRIGGERS = [
	{ chiave: 'new_transaction', nome: 'New Transaction', evento: 'movimento.creato', filtri: ['conto_id'], descrizione: "Triggers when a new transaction lands on an account (entered by hand, imported, from the bank feed or created via API)." },
	{ chiave: 'new_invoice', nome: 'New Invoice', evento: 'documento.creato', filtri: ['direzione:emessa|ricevuta'], descrizione: "Triggers when an invoice or other document (issued or received) is added." },
	{ chiave: 'new_due_item', nome: 'New Due Item', evento: 'scadenza.creata', filtri: ['direzione:incasso|pagamento'], descrizione: "Triggers when a new due item (money to collect or to pay) is created, also from an uploaded invoice." },
	{ chiave: 'due_item_overdue', nome: 'Due Item Overdue', evento: 'scadenza.scaduta', filtri: ['direzione:incasso|pagamento'], descrizione: "Triggers when a due item is still not settled the day after its due date (checked once a day)." },
	{ chiave: 'due_item_settled', nome: 'Due Item Settled', evento: 'scadenza.saldata', filtri: ['direzione:incasso|pagamento'], descrizione: "Triggers when a due item is fully settled." },
	{ chiave: 'due_item_matched', nome: 'Due Item Matched', evento: 'abbinamento.creato', filtri: ['direzione:incasso|pagamento'], descrizione: "Triggers when a transaction is matched to a due item (also partially), or the item is marked as settled outside the accounts." },
	{ chiave: 'new_contact', nome: 'New Contact', evento: 'controparte.creata', filtri: [], descrizione: "Triggers when a new customer or supplier is added." },
] as const;
