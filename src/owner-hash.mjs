import { readFile, writeFile } from 'node:fs/promises';
import { hashPassword } from './accounts.mjs';

// Usage: npm run owner:hash -- <username>   then type the password and press Enter (it is read from standard input).
// Saves ROUNDS_OWNER_USERNAME and the salted ROUNDS_OWNER_PASSWORD_HASH to the git-ignored .env. Never prints the password.
const username = process.argv[2];
if (!/^[A-Za-z0-9._-]{3,64}$/.test(username ?? '')) throw new Error('Give a username of 3 to 64 letters, digits, dots, dashes or underscores.');
let input = '';
for await (const chunk of process.stdin) input += chunk;
const password = input.replace(/\r?\n$/, '');
const hash = await hashPassword(password);
const path = new URL('../.env', import.meta.url);
let env = '';
try { env = await readFile(path, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const lines = env.split(/\r?\n/).filter((line) => line && !/^ROUNDS_OWNER_(USERNAME|PASSWORD_HASH)=/.test(line));
lines.push(`ROUNDS_OWNER_USERNAME=${username}`, `ROUNDS_OWNER_PASSWORD_HASH=${hash}`);
await writeFile(path, `${lines.join('\n')}\n`);
console.log(`Saved the owner sign-in for ${username} to .env (password hash only).`);
