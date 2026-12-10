// Outgoing email for account links (confirm an email address, reset a password).
// Providers, chosen by environment: RESEND_API_KEY (Resend) or POSTMARK_SERVER_TOKEN (Postmark), sent from EMAIL_FROM.
// With neither: a local (loopback) server keeps a simulated outbox in memory that tests and the local-only dev view read;
// a hosted server (publicHost set) says email is not configured instead of pretending to send.
// Nothing here logs a key, a token, a link or a message body.

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const outboxSize = 50;

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function checkMessage({ to, subject, text, html }) {
  if (typeof to !== 'string' || !/^[^\s@<>,]+@[^\s@<>,]+$/.test(to) || to.length > 254) throw fail(422, 'INVALID_EMAIL', 'Enter a valid email address.');
  if (typeof subject !== 'string' || !subject || /[\r\n]/.test(subject)) throw new Error('An email needs a one-line subject.');
  if (typeof text !== 'string' || !text) throw new Error('An email needs a plain-text body.');
  if (html !== undefined && typeof html !== 'string') throw new Error('The HTML body must be text.');
}

// Provider request shapes. Each returns [url, init] for fetch.
const providers = {
  resend: (key, from, message) => ['https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ from, to: [message.to], subject: message.subject, text: message.text, ...(message.html && { html: message.html }) }),
  }],
  postmark: (key, from, message) => ['https://api.postmarkapp.com/email', {
    method: 'POST',
    headers: { 'X-Postmark-Server-Token': key, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ From: from, To: message.to, Subject: message.subject, TextBody: message.text, ...(message.html && { HtmlBody: message.html }), MessageStream: 'outbound' }),
  }],
};

// env: RESEND_API_KEY | POSTMARK_SERVER_TOKEN, EMAIL_FROM. publicHost: set on a hosted server. fetchImpl: for tests.
export function createMailer(env = {}, { publicHost = null, fetchImpl = globalThis.fetch } = {}) {
  const resendKey = env.RESEND_API_KEY?.trim();
  const postmarkKey = env.POSTMARK_SERVER_TOKEN?.trim();
  const from = env.EMAIL_FROM?.trim();
  if (resendKey || postmarkKey) {
    // Half-configured email fails at start, not at the first reset request.
    if (!from || /[\r\n]/.test(from)) throw new Error('Email needs EMAIL_FROM (for example "Rounds <hello@your-domain.com>") with RESEND_API_KEY or POSTMARK_SERVER_TOKEN.');
    const provider = resendKey ? 'resend' : 'postmark';
    const key = resendKey ?? postmarkKey;
    return {
      configured: true, provider, simulated: false, outbox: null,
      async send(message) {
        checkMessage(message);
        const [url, init] = providers[provider](key, from, message);
        let response;
        try {
          response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(10_000) });
        } catch {
          throw fail(502, 'EMAIL_SEND_FAILED', 'The email could not be sent. Try again in a few minutes.');
        }
        // Postmark answers 200 with ErrorCode 0 on success; Resend answers 200 with an id.
        const result = await response.json().catch(() => null);
        if (!response.ok || (provider === 'postmark' && result?.ErrorCode !== 0)) {
          throw fail(502, 'EMAIL_SEND_FAILED', 'The email could not be sent. Try again in a few minutes.');
        }
        return { provider, id: String((provider === 'resend' ? result?.id : result?.MessageID) ?? '') };
      },
    };
  }
  if (publicHost) {
    return {
      configured: false, provider: null, simulated: false, outbox: null,
      async send() { throw fail(503, 'EMAIL_NOT_CONFIGURED', 'Email is not set up on this server yet, so no link can be sent. Ask the owner.'); },
    };
  }
  // Local only: messages stay in this process's memory. Nothing leaves the computer.
  const messages = [];
  const outbox = {
    list: () => messages.map((message) => ({ ...message })),
    latest: (to) => [...messages].reverse().find((message) => message.to === to) ?? null,
    clear: () => { messages.length = 0; },
  };
  return {
    configured: true, provider: 'outbox', simulated: true, outbox,
    // Synchronous up to the push, so the message is in the outbox as soon as send() is called.
    async send(message) {
      checkMessage(message);
      messages.push({ to: message.to, subject: message.subject, text: message.text, html: message.html ?? null, sentAt: Date.now() });
      if (messages.length > outboxSize) messages.splice(0, messages.length - outboxSize);
      return { provider: 'outbox', id: String(messages.length) };
    },
  };
}

// ---- Messages --------------------------------------------------------------------------------------------------------

function layout(heading, lines, link, button) {
  return `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#1d1a16;max-width:520px;margin:0 auto;padding:24px">
<h1 style="font-size:20px">${escapeHtml(heading)}</h1>${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')}
<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 18px;background:#f2a33a;color:#1d1a16;text-decoration:none;font-weight:600;border-radius:6px">${escapeHtml(button)}</a></p>
<p style="color:#6b645c;font-size:13px">Or copy this link into your browser: ${escapeHtml(link)}</p></body></html>`;
}

export function verificationEmail(to, link) {
  const lines = ['Confirm that this email address is yours so Rounds can use it for your account. The link works for 24 hours, once.',
    'If you did not create a Rounds account, ignore this email: nothing changes.'];
  return { to, subject: 'Confirm your email for Rounds', text: `${lines[0]}\n\n${link}\n\n${lines[1]}\n`, html: layout('Confirm your email', lines, link, 'Confirm my email') };
}

export function resetEmail(to, link) {
  const lines = ['Someone asked to reset the password for the Rounds account that uses this email. The link works for 30 minutes, once.',
    'If it was not you, ignore this email: your password stays the same.'];
  return { to, subject: 'Reset your Rounds password', text: `${lines[0]}\n\n${link}\n\n${lines[1]}\n`, html: layout('Reset your password', lines, link, 'Choose a new password') };
}
