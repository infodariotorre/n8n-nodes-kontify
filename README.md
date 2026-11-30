# n8n-nodes-kontify

This is an n8n community node. It lets you use [Kontify](https://kontify.it) — cash flow, due items and profit & loss
for small businesses — in your n8n workflows.

[Installation](#installation) · [Credentials](#credentials) · [Operations](#operations) · [Trigger](#trigger) ·
[Compatibility](#compatibility) · [Resources](#resources)

## Installation

Follow the [installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) in the n8n community
nodes documentation: **Settings → Community Nodes → Install**, package name `n8n-nodes-kontify`.

## Credentials

1. In Kontify open **Impostazioni → Integrazioni** (Settings → Integrations) and create an API key. Only the company
   owner can do it. Choose the permissions you need (read only, or read and write). The key starts with `ktf_` and is
   shown only once.
2. In n8n create a **Kontify API** credential and paste the key. Leave *Base URL* as it is.

## Operations

| Resource | Operations |
|---|---|
| Transaction | Create (on a manual account), Get, Get Many (search text, account, dates, amount range, changed after) |
| Due Item | Create (receivable or payable), Get, Get Many (direction, status, overdue only, dates, contact, invoice) |
| Contact | Create (returns the existing contact if the VAT number is already there), Get, Get Many (VAT number, text) |
| Invoice | Get, Get Many (issued/received, dates, contact) |
| Account | Get, Get Many |
| Category | Get Many |

Amounts are typed **in euros** (e.g. `-45.90`); Kontify stores cents. Every result has the original cents fields and,
next to each, a `<field>_eur` field (e.g. `importo` = `-4590`, `importo_eur` = `-45.9`). Field names in the data are
Kontify's (Italian).

Creating a transaction or a due item with an **External Reference** that already exists returns the existing record
(`gia_esistente: true`) instead of creating a duplicate.

## Trigger

**Kontify Trigger** starts a workflow instantly on: New Transaction, New Invoice, New Due Item, Due Item Overdue, Due
Item Settled, Due Item Matched, New Contact. When the workflow is activated the node subscribes to Kontify; when it is
deactivated it unsubscribes. Every delivery is signed (`Kontify-Firma`, HMAC-SHA256) and the node rejects unsigned or
tampered requests.

Kontify only delivers to a public **https** address on port 443, so your n8n must be reachable from the internet
(n8n Cloud is; self-hosted needs `WEBHOOK_URL` set to its public https address).

## Compatibility

Built with `@n8n/node-cli` 0.56 and tested with n8n 1.123. No runtime dependencies.

## Resources

- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
- Kontify API reference (OpenAPI): `https://app.kontify.it/api/v1/openapi.json`
