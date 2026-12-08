import { BridgeError } from '../errors.mjs';

// classification: credentials | rate_limit | outcome_unknown | rejected | schema (as in src/square.mjs).
export class ToastError extends BridgeError {
  constructor(classification, message, retryAfterMs = null) {
    super(classification, message);
    this.name = 'ToastError';
    this.classification = classification;
    this.retryAfterMs = retryAfterMs;
  }
}
