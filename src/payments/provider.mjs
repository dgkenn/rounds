// The payment provider port. Every provider implements:
//   kind, label
//   async execute(key, kind, params, { source })  send the command once per key; same key = same parameters
//   async lookup(key, params)                     the provider's own committed record, read independently of the command response
// Evidence: { kind, params, result: { state: 'confirmed'|'declined', providerId, amount, currency, reason? } } or null if never applied.
// A provider throws ProviderRetry when the outcome is unknown; the operation stays blocked and retries with the same key.
export class ProviderRetry extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
