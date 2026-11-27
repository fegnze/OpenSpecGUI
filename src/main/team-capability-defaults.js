'use strict';

// OAuth application IDs are public identifiers. Credentials stay in the local vault.
const documentDefaults = Object.freeze({
    feishu: { clientId: 'cli_a95602d5d2385cc2' },
    'google-drive': { clientId: '187762496343-0l1h0u28i593h5vor0379t9a2mei32e2.apps.googleusercontent.com' }
});

module.exports = { documentDefaults };
