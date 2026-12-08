export class BridgeError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
  }
}
