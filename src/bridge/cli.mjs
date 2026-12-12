#!/usr/bin/env node
// Rounds Bridge CLI: read-only support commands for the Toast close-out. There are no write commands.
// Exit codes: 0 success, 1 failure, 2 usage error. Output is JSON on stdout.
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RoundsService } from '../domain.mjs';
import { openToast, toastProblem, toastSettings } from '../server.mjs';
import { capabilityMatrix } from './capabilities.mjs';
import { isBusinessDate } from './business-date.mjs';
import { currentVenueId, defaultVenueId } from '../venues.mjs';

const usage = `Usage: npm run bridge -- <command>
  health                         Toast mode and capability summary
  validate-config                Check Toast environment variables and venue settings
  import-menu --dry-run          Show the menu diff a Toast import would produce (nothing is saved)
  closeout <yyyy-mm-dd>          Show the draft sheet and close-outs for a business date
  verify <yyyy-mm-dd> --dry-run  Compare that night with Toast (nothing is saved)
  export-diagnostics --redacted  Settings, states and counts for support (no secrets or customer data)`;

class UsageError extends Error {}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const venueId = currentVenueId(process.env.ROUNDS_VENUE_ID || defaultVenueId);
const actor = Object.freeze({ venueId, role: 'manager', id: 'bridge-cli' });

function parse(argv) {
  const [command, ...rest] = argv;
  const flags = new Set(rest.filter((arg) => arg.startsWith('--')));
  const args = rest.filter((arg) => !arg.startsWith('--'));
  const allowed = { health: [], 'validate-config': [], 'import-menu': ['--dry-run'], closeout: [], verify: ['--dry-run'], 'export-diagnostics': ['--redacted'] };
  if (!command || !Object.hasOwn(allowed, command)) throw new UsageError(command ? `Unknown command: ${command}` : 'Choose a command.');
  for (const flag of flags) if (!allowed[command].includes(flag)) throw new UsageError(`Unknown option for ${command}: ${flag}`);
  for (const flag of allowed[command]) if (!flags.has(flag)) throw new UsageError(`${command} needs ${flag}. The bridge CLI never writes.`);
  const needsDate = ['closeout', 'verify'].includes(command);
  if (args.length !== (needsDate ? 1 : 0)) throw new UsageError(needsDate ? `${command} needs one business date.` : `${command} takes no arguments.`);
  if (needsDate && !isBusinessDate(args[0])) throw new UsageError(`Not a valid business date: ${args[0]}`);
  return { command, date: args[0] };
}

function configProblems(env, service) {
  const problems = [];
  const names = ['TOAST_CLIENT_ID', 'TOAST_CLIENT_SECRET', 'TOAST_RESTAURANT_GUID'];
  const missing = names.filter((name) => !env[name]);
  if (env.ROUNDS_TOAST_LIVE_READ === '1' && missing.length) {
    problems.push({ level: 'error', code: 'toast_credentials_missing', message: `ROUNDS_TOAST_LIVE_READ=1 but ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set. Using the simulator.` });
  }
  if (env.ROUNDS_TOAST_LIVE_READ !== '1' && missing.length < names.length) {
    problems.push({ level: 'warning', code: 'toast_live_read_off', message: 'Toast credentials are set but ROUNDS_TOAST_LIVE_READ is not 1. Using the simulator.' });
  }
  const toastIssue = toastProblem(toastSettings(env));
  if (toastIssue) problems.push({ level: 'error', code: 'toast_venue', message: toastIssue });
  const config = service.config(venueId);
  if (!config.roundsPaymentGuid) {
    problems.push({ level: 'warning', code: 'payment_type_missing', message: 'No Toast payment type ID for Rounds yet. Import the Toast menu or set it in Service settings.' });
  }
  return { config: { posRoute: config.posRoute, taxBps: config.taxBps, timeZone: config.timeZone, closeoutHour: config.closeoutHour,
    roundsPaymentGuidSet: Boolean(config.roundsPaymentGuid) }, problems };
}

async function main(argv, env) {
  const { command, date } = parse(argv);
  const dataDir = env.ROUNDS_DATA_DIR ? resolve(env.ROUNDS_DATA_DIR) : resolve(root, 'data');
  // Read-only: a mistyped ROUNDS_DATA_DIR fails instead of creating an empty database, and nothing is migrated.
  // Toast settings that can't serve one bar stop every command except the check that explains them.
  const toastIssue = toastProblem(toastSettings(env));
  if (toastIssue && command !== 'validate-config') return { code: 1, output: { ok: false, error: toastIssue } };
  const toast = openToast(dataDir, env, { readOnly: true });
  let service;
  try {
    service = new RoundsService({ dbPath: resolve(dataDir, 'rounds.sqlite'), providerPath: resolve(dataDir, 'provider.sqlite'), toast: toast.adapter, toastVenue: toast.venue, readOnly: true });
    const toastMode = toastSettings(env).mode;
    if (command === 'health') {
      const matrix = capabilityMatrix().filter((row) => row.provider === 'toast');
      return { code: 0, output: { ok: true, toastMode, venueId, node: process.version,
        toastCapabilities: Object.fromEntries(matrix.map((row) => [row.capability, row.level])) } };
    }
    if (command === 'validate-config') {
      const report = configProblems(env, service);
      return { code: report.problems.some((problem) => problem.level === 'error') ? 1 : 0, output: { toastMode, ...report } };
    }
    if (command === 'import-menu') return { code: 0, output: { toastMode, ...(await service.previewMenuImport(actor)) } };
    if (command === 'closeout') {
      return { code: 0, output: { toastMode, draft: service.closeoutDraft(actor, date),
        closeouts: service.listCloseouts(actor).filter((row) => row.businessDate === date) } };
    }
    if (command === 'verify') return { code: 0, output: { toastMode, ...(await service.previewVerification(actor, date)) } };
    return { code: 0, output: { toastMode, venueId, capabilities: capabilityMatrix(), ...service.diagnostics(actor) } };
  } finally {
    service?.close();
    toast.simulator?.close();
  }
}

try {
  const { code, output } = await main(process.argv.slice(2), process.env);
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  process.exitCode = code;
} catch (error) {
  if (error instanceof UsageError) {
    process.stderr.write(`${error.message}\n\n${usage}\n`);
    process.exitCode = 2;
  } else {
    // Messages only: Toast and domain errors never carry credentials, and stack traces stay out of support output.
    process.stdout.write(`${JSON.stringify({ ok: false, code: error.code ?? 'failed', message: error.message }, null, 2)}\n`);
    process.exitCode = 1;
  }
}
