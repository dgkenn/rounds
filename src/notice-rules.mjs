// Pure rules shared by the APNs client (src/apns.mjs, Node only) and the service (src/domain.mjs, also bundled into the
// stand-alone demo, so this file imports nothing).

// A device token as the app reports it: 32 bytes in hex today; Apple says not to rely on the length, so up to 100 bytes.
export function isDeviceToken(value) {
  return typeof value === 'string' && /^[0-9a-f]{64,200}$/i.test(value) && value.length % 2 === 0;
}

// Apple's answers: the device is gone (forget it), or worth another try later (unreachable, throttled, Apple's own error).
export const deviceGone = ({ status, reason }) => status === 410 || (status === 400 && ['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic'].includes(reason));
export const worthRetry = ({ status }) => status === 0 || status === 429 || status >= 500;
