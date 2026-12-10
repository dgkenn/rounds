import { request as httpRequest } from 'node:http';

// fetch() never sends a Host header of its own (it is a forbidden header), so a request to a test server that runs with a public
// host name would reach it as a loopback name, which the hosted server refuses (security finding 15). This sends the Host given,
// the way the host's HTTPS proxy delivers requests, and answers with the parts of a fetch Response the tests use.
export function hostedFetch(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((accept, reject) => {
    const request = httpRequest(url, { method, headers }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        accept({ status: response.statusCode, headers: { get: (name) => response.headers[name.toLowerCase()] ?? null },
          json: async () => JSON.parse(text), text: async () => text });
      });
    });
    request.on('error', reject);
    request.end(body);
  });
}
