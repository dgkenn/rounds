import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';

// Face ID sign-in (docs/superpowers/specs/2026-12-11-passkeys-design.md). WebAuthn's parsing and signature checks are done
// by @simplewebauthn/server; this file sets Rounds' rules: user verification required (Face ID or passcode, not just a
// tap), no attestation, discoverable credentials, and a challenge that the caller's store hands out once.

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const timeout = 120_000;
// ES256 and EdDSA cover every phone and laptop that makes passkeys; RS256 for older Windows Hello.
const algorithms = [-7, -8, -257];
// The store's challenge is base64url text; the library takes the bytes, so the browser signs exactly that text back.
const bytes = (challenge) => new Uint8Array(Buffer.from(challenge, 'base64url'));

export async function registrationOptions({ rpID, userId, userName, displayName, challenge, existing }) {
  return generateRegistrationOptions({
    rpName: 'Rounds', rpID, userID: new TextEncoder().encode(userId), userName, userDisplayName: displayName, challenge: bytes(challenge), timeout,
    attestationType: 'none', supportedAlgorithmIDs: algorithms,
    excludeCredentials: existing.map((id) => ({ id })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
}

// takeChallenge(challenge) → true once for a challenge this server handed out for this purpose and this caller.
export async function checkRegistration({ response, takeChallenge, origin, rpID }) {
  let result;
  try {
    result = await verifyRegistrationResponse({ response, expectedChallenge: takeChallenge, expectedOrigin: origin, expectedRPID: rpID,
      requireUserVerification: true, supportedAlgorithmIDs: algorithms });
  } catch {
    throw fail(400, 'PASSKEY_FAILED', 'That passkey could not be added. Try again.');
  }
  if (!result.verified) throw fail(400, 'PASSKEY_FAILED', 'That passkey could not be added. Try again.');
  const { credential } = result.registrationInfo;
  return { id: credential.id, publicKey: credential.publicKey, counter: credential.counter, transports: response.response?.transports ?? [] };
}

export async function signInOptions({ rpID, challenge }) {
  return generateAuthenticationOptions({ rpID, challenge: bytes(challenge), timeout, userVerification: 'required' });
}

export async function checkSignIn({ response, takeChallenge, origin, rpID, credential }) {
  let result;
  try {
    result = await verifyAuthenticationResponse({ response, expectedChallenge: takeChallenge, expectedOrigin: origin, expectedRPID: rpID,
      credential, requireUserVerification: true });
  } catch {
    throw fail(401, 'PASSKEY_FAILED', 'Face ID sign-in didn’t work. Try again, or use your password.');
  }
  if (!result.verified) throw fail(401, 'PASSKEY_FAILED', 'Face ID sign-in didn’t work. Try again, or use your password.');
  return { newCounter: result.authenticationInfo.newCounter };
}

// What the passkey is called on the Account page: the kind of device it was added on.
export function deviceName(userAgent = '') {
  const agent = String(userAgent);
  if (/iPhone/.test(agent)) return 'iPhone';
  if (/iPad/.test(agent)) return 'iPad';
  if (/Android/.test(agent)) return 'Android phone';
  if (/Macintosh|Mac OS X/.test(agent)) return 'Mac';
  if (/Windows/.test(agent)) return 'Windows PC';
  return 'Passkey';
}

// The browser's response, checked for shape before the library sees it: a plain object with string fields, of a sane size.
export function responseShape(value, kind) {
  const ok = value && typeof value === 'object' && !Array.isArray(value) && typeof value.id === 'string' && value.id.length <= 1400
    && value.rawId === value.id && value.type === 'public-key' && value.response && typeof value.response === 'object'
    && typeof value.response.clientDataJSON === 'string'
    && (kind === 'register' ? typeof value.response.attestationObject === 'string' : typeof value.response.authenticatorData === 'string' && typeof value.response.signature === 'string');
  if (!ok || JSON.stringify(value).length > 20_000) throw fail(400, 'PASSKEY_FAILED', 'That passkey answer was not readable. Try again.');
  return { ...value, clientExtensionResults: value.clientExtensionResults && typeof value.clientExtensionResults === 'object' ? value.clientExtensionResults : {} };
}
