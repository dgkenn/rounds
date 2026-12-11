import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RoundsService } from '../src/domain.mjs';

// Deleting an account also removes the notification addresses saved for it, as guest and as manager, at every bar.
// Orders stay: they are the bar's receipts (see /privacy).
test('forgetPerson removes every push subscription of that account and nobody else’s', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-forget-'));
  const svc = new RoundsService({ dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite'), push: { fetchImpl: async () => ({ status: 201 }), subject: 'https://rounds.example' } });
  t.after(() => { svc.close(); rmSync(folder, { recursive: true, force: true }); });
  const keys = () => ({ p256dh: createECDH('prime256v1').generateKeys().toString('base64url'), auth: Buffer.alloc(16, 7).toString('base64url') });
  const venueId = 'small-victories';
  svc.subscribePush({ venueId, id: 'user-ada', role: 'customer' }, { endpoint: 'https://fcm.googleapis.com/fcm/send/ada-phone', keys: keys() });
  svc.subscribePush({ venueId, id: 'user-ada', role: 'manager' }, { endpoint: 'https://fcm.googleapis.com/fcm/send/ada-ipad', keys: keys() });
  svc.subscribePush({ venueId, id: 'user-bo', role: 'customer' }, { endpoint: 'https://fcm.googleapis.com/fcm/send/bo-phone', keys: keys() });
  assert.deepEqual(svc.forgetPerson('user-ada'), { pushSubscriptions: 2, appDevices: 0 });
  assert.deepEqual(svc.forgetPerson('user-ada'), { pushSubscriptions: 0, appDevices: 0 });
  assert.throws(() => svc.forgetPerson(''), (error) => error.status === 422);
  // Bo's phone still gets notices.
  svc.subscribePush({ venueId, id: 'user-bo', role: 'customer' }, { endpoint: 'https://fcm.googleapis.com/fcm/send/bo-phone', keys: keys() });
  assert.deepEqual(svc.forgetPerson('user-bo'), { pushSubscriptions: 1, appDevices: 0 });
});
