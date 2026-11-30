import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class KontifyApi implements ICredentialType {
	name = 'kontifyApi';

	displayName = 'Kontify API';

	icon: Icon = { light: 'file:kontify.svg', dark: 'file:kontify.svg' };

	documentationUrl = 'https://github.com/infodariotorre/n8n-nodes-kontify#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			placeholder: 'ktf_…',
			description:
				'Create it in Kontify under Settings → Integrations (Impostazioni → Integrazioni). It starts with ktf_ and is shown only once.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://app.kontify.it/api/v1',
			description: 'Leave as is. Change it only to test against another Kontify environment.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl.replace(/\\/$/, "")}}',
			url: '/azienda',
			method: 'GET',
		},
	};
}
