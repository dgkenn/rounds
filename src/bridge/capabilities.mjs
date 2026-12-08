import { BridgeError } from './errors.mjs';

// Evidence levels, weakest first. "unsupported" means disabled, never simulated as success.
export const capabilityLevels = Object.freeze(['unsupported', 'scaffold', 'mock_verified', 'sandbox_verified', 'device_verified', 'pilot_verified']);

export const capabilityNames = Object.freeze(['merchant_auth', 'location_discovery', 'menu_import', 'item_mapping', 'price_sync',
  'availability', 'tax_config', 'order_create', 'payment_attach', 'external_tender', 'order_update', 'fulfillment_updates',
  'kitchen_routing', 'cancellation', 'refund_sync', 'historical_sales', 'order_read', 'webhooks', 'settlement', 'offline',
  'idempotency', 'lookup_by_reference']);

const declare = (levels) => Object.freeze(Object.fromEntries(capabilityNames.map((name) => [name, levels[name] ?? 'unsupported'])));

export const providerCapabilities = Object.freeze({
  // The local provider simulator: per-order sale, refund and handoff records with idempotent keys.
  simulator: declare({ order_create: 'mock_verified', refund_sync: 'mock_verified', fulfillment_updates: 'mock_verified',
    idempotency: 'mock_verified', lookup_by_reference: 'mock_verified' }),
  // Toast Standard API access: read-only. Order writes need partner or custom-integration approval.
  toast: declare({ merchant_auth: 'mock_verified', menu_import: 'mock_verified', item_mapping: 'mock_verified',
    price_sync: 'mock_verified', order_read: 'mock_verified', historical_sales: 'mock_verified' }),
  // Square contract scaffold (src/square.mjs). Not connected to the running app.
  square: declare({ merchant_auth: 'scaffold', location_discovery: 'mock_verified', order_create: 'scaffold',
    payment_attach: 'scaffold', refund_sync: 'scaffold', idempotency: 'scaffold', webhooks: 'scaffold', lookup_by_reference: 'scaffold' }),
  // ItsaCheckmate: reserved route, nothing built.
  checkmate: declare({}),
});

export function defineAdapter(provider, capabilities, operations) {
  if (typeof provider !== 'string' || !provider) throw new TypeError('An adapter needs a provider name.');
  const declared = Object.keys(capabilities ?? {});
  const unknown = declared.filter((name) => !capabilityNames.includes(name));
  const missing = capabilityNames.filter((name) => !declared.includes(name));
  if (unknown.length || missing.length) {
    throw new TypeError(`Adapter ${provider} capability declaration is invalid (unknown: ${unknown.join(', ') || 'none'}; missing: ${missing.join(', ') || 'none'}).`);
  }
  for (const [name, level] of Object.entries(capabilities)) {
    if (!capabilityLevels.includes(level)) throw new TypeError(`Adapter ${provider} declares unknown level ${level} for ${name}.`);
  }
  return Object.freeze({ provider, capabilities: Object.freeze({ ...capabilities }), ...operations });
}

export function requireCapability(adapter, name, minimum = 'mock_verified') {
  const level = adapter?.capabilities?.[name] ?? 'unsupported';
  if (capabilityLevels.indexOf(level) < capabilityLevels.indexOf(minimum)) {
    throw new BridgeError('unsupported_capability', `${adapter?.provider ?? 'This provider'} does not support ${name} at ${minimum} level.`);
  }
}

export function capabilityMatrix() {
  return Object.entries(providerCapabilities).flatMap(([provider, levels]) =>
    capabilityNames.map((capability) => ({ provider, capability, level: levels[capability] })));
}
