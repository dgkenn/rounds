import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export function connect(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;`);
  return db;
}

// Support tools only: never creates a file, migrates, or changes a pragma. SQLite may still add its WAL side files.
export function connectReadOnly(path) {
  if (!existsSync(path)) throw Object.assign(new Error(`No Rounds data at ${path}. Check ROUNDS_DATA_DIR.`), { code: 'data_missing' });
  const db = new DatabaseSync(path, { readOnly: true });
  db.exec('PRAGMA busy_timeout = 5000;');
  return db;
}

export function openRoundsDbReadOnly(path) {
  const db = connectReadOnly(path);
  const has = (table, column) => db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column);
  if (!has('closeouts', 'matched_checks') || !has('catalog_items', 'item_id')) {
    db.close();
    throw Object.assign(new Error('This Rounds database is from an older build. Start the server once to update it.'), { code: 'schema_out_of_date' });
  }
  return db;
}

export function transaction(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// The money snapshot must add up: subtotal - comp + tax + tip + Rounds fee = total, all whole cents, total positive. A comp
// (a manager's credit, docs/superpowers/specs/2026-12-11-manager-dashboard-disputes-design.md §5) is absent or 1..subtotal.
const balancedOrderMoney = `
  CREATE TRIGGER balanced_order_money BEFORE INSERT ON orders
    WHEN NOT (json_type(NEW.money, '$.total') = 'integer' AND json_type(NEW.money, '$.subtotal') = 'integer'
      AND json_type(NEW.money, '$.tax') = 'integer' AND json_type(NEW.money, '$.tip') = 'integer'
      AND json_type(NEW.money, '$.customerFee') = 'integer' AND json_extract(NEW.money, '$.total') > 0
      AND (json_type(NEW.money, '$.comp') IS NULL OR (json_type(NEW.money, '$.comp') = 'integer'
        AND json_extract(NEW.money, '$.comp') BETWEEN 1 AND json_extract(NEW.money, '$.subtotal')))
      AND json_extract(NEW.money, '$.subtotal') - COALESCE(json_extract(NEW.money, '$.comp'), 0) + json_extract(NEW.money, '$.tax')
        + json_extract(NEW.money, '$.tip') + json_extract(NEW.money, '$.customerFee') = json_extract(NEW.money, '$.total'))
    BEGIN SELECT RAISE(ABORT, 'order money does not add up'); END;`;

export function openRoundsDb(path) {
  const db = connect(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS venue_config (
      venue_id TEXT PRIMARY KEY,
      paused INTEGER NOT NULL DEFAULT 0,
      rush_mode INTEGER NOT NULL DEFAULT 0,
      pos_offline INTEGER NOT NULL DEFAULT 0,
      capture_failure INTEGER NOT NULL DEFAULT 0,
      capacity_seconds INTEGER NOT NULL DEFAULT 180
    ) STRICT;
    CREATE TABLE IF NOT EXISTS orders (
      number INTEGER PRIMARY KEY,
      id TEXT NOT NULL UNIQUE,
      venue_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      checkout_key TEXT NOT NULL,
      checkout_request TEXT NOT NULL,
      money TEXT NOT NULL CHECK(json_valid(money)),
      currency TEXT NOT NULL CHECK(currency = 'USD'),
      owner_id TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
      payment_state TEXT NOT NULL,
      provider_id TEXT UNIQUE,
      refunded INTEGER NOT NULL DEFAULT 0 CHECK(refunded >= 0),
      fulfillment TEXT NOT NULL,
      pos_state TEXT NOT NULL DEFAULT 'not_required',
      pos_external_id TEXT UNIQUE,
      settlement_state TEXT NOT NULL DEFAULT 'unverified',
      word TEXT NOT NULL,
      claim_token TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      closed_at INTEGER,
      confirmed_at INTEGER,
      UNIQUE(venue_id, customer_id, checkout_key)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS active_order_word ON orders(venue_id, word) WHERE closed_at IS NULL;
    CREATE INDEX IF NOT EXISTS venue_orders ON orders(venue_id, number);
    CREATE INDEX IF NOT EXISTS expire_orders ON orders(expires_at) WHERE payment_state = 'authorization_confirmed';
    CREATE TABLE IF NOT EXISTS order_lines (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id),
      position INTEGER NOT NULL,
      item_id TEXT NOT NULL,
      name TEXT NOT NULL,
      unit_price INTEGER NOT NULL CHECK(unit_price >= 0),
      prep_seconds INTEGER NOT NULL CHECK(prep_seconds > 0),
      modifier TEXT,
      prepared INTEGER NOT NULL DEFAULT 0 CHECK(prepared IN (0, 1)),
      UNIQUE(order_id, position)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS payment_operations (
      key TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id),
      kind TEXT NOT NULL CHECK(kind IN ('authorize','capture','void','refund')),
      client_key TEXT,
      params TEXT NOT NULL CHECK(json_valid(params)),
      state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','unknown','succeeded','failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      finished_at INTEGER,
      UNIQUE(order_id, kind, client_key)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS singular_payment_operation ON payment_operations(order_id, kind) WHERE kind != 'refund';
    CREATE INDEX IF NOT EXISTS due_payment_operations ON payment_operations(next_attempt_at) WHERE state IN ('pending','unknown');
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY,
      venue_id TEXT NOT NULL,
      order_id TEXT REFERENCES orders(id),
      type TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      version INTEGER,
      created_at INTEGER NOT NULL,
      detail TEXT NOT NULL CHECK(json_valid(detail))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS venue_events ON events(venue_id, id);
    CREATE TABLE IF NOT EXISTS ledger (
      operation_key TEXT NOT NULL REFERENCES payment_operations(key),
      account TEXT NOT NULL,
      amount INTEGER NOT NULL,
      PRIMARY KEY(operation_key, account)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS outbox (
      id INTEGER PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      order_id TEXT NOT NULL REFERENCES orders(id),
      type TEXT NOT NULL,
      paid_revision INTEGER NOT NULL,
      params TEXT NOT NULL CHECK(json_valid(params)),
      state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','blocked','synced')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL,
      last_attempt_at INTEGER,
      last_error TEXT,
      external_id TEXT,
      created_at INTEGER NOT NULL,
      UNIQUE(order_id, paid_revision)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS due_pos_operations ON outbox(next_attempt_at) WHERE state != 'synced';

    CREATE TRIGGER IF NOT EXISTS immutable_order_snapshot BEFORE UPDATE OF id, venue_id, customer_id, customer_name, checkout_key, checkout_request, money, currency, word, claim_token, created_at, expires_at ON orders
      BEGIN SELECT RAISE(ABORT, 'order snapshot is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_payment_request BEFORE UPDATE OF key, order_id, kind, client_key, params, created_at ON payment_operations
      BEGIN SELECT RAISE(ABORT, 'payment request is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_pos_request BEFORE UPDATE OF key, order_id, type, paid_revision, params, created_at ON outbox
      BEGIN SELECT RAISE(ABORT, 'POS request is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_ledger_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_ledger_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_event_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'event is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_event_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'event is immutable'); END;
    -- Money records are append-only: an order, its drinks, its payment and POS requests are never deleted,
    -- and no drink is added once the order's payment was requested.
    CREATE TRIGGER IF NOT EXISTS keep_orders BEFORE DELETE ON orders BEGIN SELECT RAISE(ABORT, 'orders are never deleted'); END;
    CREATE TRIGGER IF NOT EXISTS keep_order_lines BEFORE DELETE ON order_lines BEGIN SELECT RAISE(ABORT, 'order lines are never deleted'); END;
    CREATE TRIGGER IF NOT EXISTS keep_payment_operations BEFORE DELETE ON payment_operations BEGIN SELECT RAISE(ABORT, 'payment operations are never deleted'); END;
    CREATE TRIGGER IF NOT EXISTS keep_pos_requests BEFORE DELETE ON outbox BEGIN SELECT RAISE(ABORT, 'POS requests are never deleted'); END;
    CREATE TRIGGER IF NOT EXISTS sealed_order_lines BEFORE INSERT ON order_lines
      WHEN EXISTS (SELECT 1 FROM payment_operations WHERE order_id = NEW.order_id)
      BEGIN SELECT RAISE(ABORT, 'order lines are sealed once payment is requested'); END;
    CREATE TABLE IF NOT EXISTS item_availability (
      venue_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      available INTEGER NOT NULL CHECK(available IN (0, 1)),
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(venue_id, item_id)
    ) STRICT;
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS catalog_items (
      venue_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      external_id TEXT,
      source TEXT NOT NULL CHECK(source IN ('prototype','toast')),
      position INTEGER NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL,
      menu_group TEXT NOT NULL DEFAULT '',
      price INTEGER CHECK(price IS NULL OR price >= 0),
      prep_seconds INTEGER NOT NULL CHECK(prep_seconds > 0),
      prep_source TEXT NOT NULL CHECK(prep_source IN ('estimated','observed')),
      modifiers TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(modifiers)),
      required_modifier INTEGER NOT NULL DEFAULT 0 CHECK(required_modifier IN (0, 1)),
      enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
      blocked_reason TEXT,
      catalog_version INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY(venue_id, item_id),
      CHECK(enabled = 0 OR (blocked_reason IS NULL AND price IS NOT NULL))
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS catalog_external_item ON catalog_items(venue_id, external_id) WHERE external_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS catalog_imports (
      id TEXT PRIMARY KEY,
      venue_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending_review','published','rejected')),
      diff TEXT NOT NULL CHECK(json_valid(diff)),
      items TEXT NOT NULL CHECK(json_valid(items)),
      published_at INTEGER
    ) STRICT;
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS closeouts (
      id TEXT PRIMARY KEY,
      venue_id TEXT NOT NULL,
      business_date TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK(revision > 0),
      state TEXT NOT NULL CHECK(state IN ('draft','issued','entered','verified','discrepancy','waived')),
      sheet TEXT NOT NULL CHECK(json_valid(sheet)),
      findings TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(findings)),
      created_at INTEGER NOT NULL,
      issued_by TEXT NOT NULL,
      entered_at INTEGER,
      entered_by TEXT,
      verified_at INTEGER,
      last_checked_at INTEGER,
      waived_by TEXT,
      waive_reason TEXT,
      UNIQUE(venue_id, business_date, revision)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS closeout_members (
      venue_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('sale','refund')),
      ref TEXT NOT NULL,
      closeout_id TEXT NOT NULL REFERENCES closeouts(id),
      PRIMARY KEY(venue_id, kind, ref)
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS immutable_closeout_sheet BEFORE UPDATE OF sheet, business_date, revision, venue_id ON closeouts
      BEGIN SELECT RAISE(ABORT, 'close-out sheet is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_closeout_member_update BEFORE UPDATE ON closeout_members
      BEGIN SELECT RAISE(ABORT, 'close-out membership is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_closeout_member_delete BEFORE DELETE ON closeout_members
      BEGIN SELECT RAISE(ABORT, 'close-out membership is immutable'); END;
  `);
  // Additive, idempotent migrations for databases created by earlier builds.
  const addColumn = (table, column, definition) => {
    const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));
    if (!columns.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };
  addColumn('orders', 'service_issue', 'TEXT CHECK(service_issue IS NULL OR json_valid(service_issue))');
  addColumn('order_lines', 'external_item_id', 'TEXT');
  addColumn('venue_config', 'pos_route', "TEXT NOT NULL DEFAULT 'simulator'");
  addColumn('venue_config', 'tax_bps', 'INTEGER NOT NULL DEFAULT 625 CHECK(tax_bps BETWEEN 0 AND 2500)');
  addColumn('venue_config', 'time_zone', "TEXT NOT NULL DEFAULT 'America/New_York'");
  addColumn('venue_config', 'closeout_hour', 'INTEGER NOT NULL DEFAULT 4 CHECK(closeout_hour BETWEEN 0 AND 23)');
  addColumn('venue_config', 'rounds_payment_guid', 'TEXT');
  addColumn('orders', 'business_date', 'TEXT');
  addColumn('orders', 'pos_route', 'TEXT');
  addColumn('payment_operations', 'business_date', 'TEXT');
  // A process holds an operation while it waits on the provider, so two processes never send it at once.
  addColumn('payment_operations', 'leased_until', 'INTEGER');
  addColumn('closeouts', 'matched_checks', "TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(matched_checks))");
  addColumn('closeouts', 'last_error', 'TEXT');
  addColumn('closeouts', 'last_error_at', 'INTEGER');
  addColumn('orders', 'customer_first_name', "TEXT NOT NULL DEFAULT ''");
  addColumn('orders', 'customer_last_name', "TEXT NOT NULL DEFAULT ''");
  // Bar tabs (docs/superpowers/specs/2026-12-10-bar-tabs-design.md). A closed tab becomes one ordinary order.
  addColumn('orders', 'tab_id', 'TEXT');
  addColumn('venue_config', 'tabs_enabled', 'INTEGER NOT NULL DEFAULT 1 CHECK(tabs_enabled IN (0, 1))');
  addColumn('venue_config', 'tab_hold', 'INTEGER NOT NULL DEFAULT 6000 CHECK(tab_hold BETWEEN 2000 AND 50000)');
  addColumn('venue_config', 'tab_close_hour', 'INTEGER NOT NULL DEFAULT 2 CHECK(tab_close_hour BETWEEN 0 AND 23)');
  addColumn('venue_config', 'tab_grace_minutes', 'INTEGER NOT NULL DEFAULT 60 CHECK(tab_grace_minutes BETWEEN 0 AND 180)');
  db.exec(`
    CREATE TABLE IF NOT EXISTS tabs (
      number INTEGER PRIMARY KEY,
      id TEXT NOT NULL UNIQUE,
      venue_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      customer_first_name TEXT NOT NULL DEFAULT '',
      customer_last_name TEXT NOT NULL DEFAULT '',
      open_key TEXT NOT NULL,
      open_request TEXT NOT NULL CHECK(json_valid(open_request)),
      word TEXT NOT NULL,
      claim_token TEXT NOT NULL UNIQUE,
      state TEXT NOT NULL CHECK(state IN ('opening','open','closed','declined','released')),
      version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
      hold_key TEXT,
      hold_amount INTEGER NOT NULL DEFAULT 0 CHECK(hold_amount >= 0),
      tip_bps INTEGER CHECK(tip_bps IS NULL OR tip_bps BETWEEN 0 AND 2500),
      close_requested_at INTEGER,
      notice_at INTEGER NOT NULL,
      auto_close_at INTEGER NOT NULL,
      notified_at INTEGER,
      business_date TEXT NOT NULL,
      order_id TEXT UNIQUE,
      closed_by TEXT,
      close_reason TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      closed_at INTEGER,
      UNIQUE(venue_id, customer_id, open_key)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_tab ON tabs(venue_id, customer_id) WHERE state IN ('opening','open');
    CREATE UNIQUE INDEX IF NOT EXISTS active_tab_word ON tabs(venue_id, word) WHERE state IN ('opening','open');
    CREATE TABLE IF NOT EXISTS tab_lines (
      id TEXT PRIMARY KEY,
      tab_id TEXT NOT NULL REFERENCES tabs(id),
      position INTEGER NOT NULL,
      client_key TEXT NOT NULL,
      item_id TEXT NOT NULL,
      name TEXT NOT NULL,
      unit_price INTEGER NOT NULL CHECK(unit_price >= 0),
      prep_seconds INTEGER NOT NULL CHECK(prep_seconds > 0),
      modifier TEXT,
      external_item_id TEXT,
      added_by TEXT NOT NULL,
      added_at INTEGER NOT NULL,
      removed_at INTEGER,
      removed_by TEXT,
      UNIQUE(tab_id, position),
      UNIQUE(tab_id, client_key)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS tab_operations (
      key TEXT PRIMARY KEY,
      tab_id TEXT NOT NULL REFERENCES tabs(id),
      kind TEXT NOT NULL CHECK(kind IN ('authorize','void')),
      hold_key TEXT NOT NULL,
      client_key TEXT,
      params TEXT NOT NULL CHECK(json_valid(params)),
      state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','unknown','succeeded','failed')),
      provider_id TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL,
      leased_until INTEGER,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      finished_at INTEGER,
      UNIQUE(hold_key, kind),
      UNIQUE(tab_id, kind, client_key)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS due_tab_operations ON tab_operations(next_attempt_at) WHERE state IN ('pending','unknown');
    -- A card the guest chose to save for one tab, so the tab can add room without them. Saved from the tab's own opening
    -- hold and removed when the tab ends or the guest asks. Rounds keeps only the provider's ids and the last four digits.
    CREATE TABLE IF NOT EXISTS tab_cards (
      tab_id TEXT PRIMARY KEY REFERENCES tabs(id),
      key TEXT NOT NULL UNIQUE,
      state TEXT NOT NULL CHECK(state IN ('saving','saved','refused','removing','removed')),
      source_hold_key TEXT NOT NULL,
      card_id TEXT,
      customer_ref TEXT,
      last4 TEXT,
      brand TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL,
      leased_until INTEGER,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      venue_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS guest_push ON push_subscriptions(venue_id, customer_id);
    -- The iPhone app's notification addresses (APNs device tokens). A token belongs to whoever signed in last on that phone.
    CREATE TABLE IF NOT EXISTS apns_devices (
      token TEXT PRIMARY KEY,
      venue_id TEXT NOT NULL,
      person_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('customer','bartender','manager')),
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS apns_people ON apns_devices(venue_id, role, person_id);
    -- Notification outbox: one row per delivery, written in the same transaction as the order or tab change it announces,
    -- sent after commit and retried for a short while. A notice never changes an order or moves money.
    CREATE TABLE IF NOT EXISTS notice_outbox (
      id INTEGER PRIMARY KEY,
      venue_id TEXT NOT NULL,
      transport TEXT NOT NULL CHECK(transport IN ('apns','web')),
      target TEXT NOT NULL,
      payload TEXT NOT NULL CHECK(json_valid(payload)),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS notice_due ON notice_outbox(next_attempt_at);
    CREATE TABLE IF NOT EXISTS server_keys (
      name TEXT PRIMARY KEY,
      value TEXT NOT NULL
    ) STRICT;
    -- Square webhooks (each event stored once) and what they told us. A webhook never moves money or changes an order's state:
    -- it records refunds and disputes made outside Rounds and asks the worker to read Square again.
    CREATE TABLE IF NOT EXISTS provider_events (
      event_id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      object_id TEXT,
      order_id TEXT,
      received_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS provider_refunds (
      id TEXT PRIMARY KEY,
      payment_id TEXT NOT NULL,
      order_id TEXT,
      amount INTEGER NOT NULL CHECK(amount >= 0),
      status TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS disputes (
      id TEXT PRIMARY KEY,
      payment_id TEXT NOT NULL,
      order_id TEXT,
      venue_id TEXT,
      state TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK(amount >= 0),
      reason TEXT,
      due_at TEXT,
      updated_at INTEGER NOT NULL
    ) STRICT;
    -- The last time each payment was compared with the provider's own record, and what differed (NULL: nothing).
    CREATE TABLE IF NOT EXISTS provider_audits (
      provider_id TEXT PRIMARY KEY,
      venue_id TEXT NOT NULL,
      order_id TEXT,
      tab_id TEXT,
      checked_at INTEGER NOT NULL,
      due_at INTEGER,
      status TEXT,
      finding TEXT,
      detail TEXT
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS immutable_tab_snapshot BEFORE UPDATE OF id, venue_id, customer_id, customer_name, customer_first_name, customer_last_name, open_key, open_request, word, claim_token, business_date, created_at ON tabs
      BEGIN SELECT RAISE(ABORT, 'tab snapshot is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS settled_tab BEFORE UPDATE ON tabs
      WHEN OLD.state IN ('closed','declined','released') AND (NEW.state IS NOT OLD.state OR NEW.hold_key IS NOT OLD.hold_key
        OR NEW.hold_amount IS NOT OLD.hold_amount OR NEW.order_id IS NOT OLD.order_id OR NEW.tip_bps IS NOT OLD.tip_bps)
      BEGIN SELECT RAISE(ABORT, 'a settled tab is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS keep_tabs BEFORE DELETE ON tabs BEGIN SELECT RAISE(ABORT, 'tabs are never deleted'); END;
    CREATE TRIGGER IF NOT EXISTS keep_tab_lines BEFORE DELETE ON tab_lines BEGIN SELECT RAISE(ABORT, 'tab lines are never deleted'); END;
    CREATE TRIGGER IF NOT EXISTS keep_tab_operations BEFORE DELETE ON tab_operations BEGIN SELECT RAISE(ABORT, 'tab operations are never deleted'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_tab_line BEFORE UPDATE OF id, tab_id, position, client_key, item_id, name, unit_price, prep_seconds, modifier, external_item_id, added_by, added_at ON tab_lines
      BEGIN SELECT RAISE(ABORT, 'price snapshot is immutable'); END;
    -- Drinks go on a tab, or come off it, only while it is open.
    CREATE TRIGGER IF NOT EXISTS open_tab_lines BEFORE INSERT ON tab_lines
      WHEN (SELECT state FROM tabs WHERE id = NEW.tab_id) IS NOT 'open'
      BEGIN SELECT RAISE(ABORT, 'drinks are added only to an open tab'); END;
    CREATE TRIGGER IF NOT EXISTS open_tab_line_removal BEFORE UPDATE OF removed_at, removed_by ON tab_lines
      WHEN OLD.removed_at IS NOT NULL OR (SELECT state FROM tabs WHERE id = NEW.tab_id) IS NOT 'open'
      BEGIN SELECT RAISE(ABORT, 'drinks are removed only once, from an open tab'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_tab_request BEFORE UPDATE OF key, tab_id, kind, hold_key, client_key, params, created_at ON tab_operations
      BEGIN SELECT RAISE(ABORT, 'payment request is immutable'); END;
  `);
  // A drink was refused for want of room: the guest has been asked to approve a bigger hold. Cleared when one is confirmed.
  addColumn('tabs', 'room_requested_at', 'INTEGER');
  // The bartender asked a guest who seems to have left to pick a tip. The 25% walk-out close unlocks 15 minutes later.
  addColumn('tabs', 'left_asked_at', 'INTEGER');
  // Self-service tabs (docs/superpowers/specs/2026-12-11-self-service-tabs-and-preferences-design.md). A guest's own request is a
  // line with requested_at set; it is charged only once a bartender pours it (poured_at, poured_by). Bartender lines leave
  // requested_at NULL and count as poured. The seat or table the tab was opened from.
  addColumn('tabs', 'spot', 'TEXT');
  addColumn('tab_lines', 'requested_at', 'INTEGER');
  addColumn('tab_lines', 'poured_at', 'INTEGER');
  addColumn('tab_lines', 'poured_by', 'TEXT');
  db.exec(`CREATE TRIGGER IF NOT EXISTS poured_once BEFORE UPDATE OF requested_at, poured_at, poured_by ON tab_lines
    WHEN NEW.requested_at IS NOT OLD.requested_at OR OLD.requested_at IS NULL OR OLD.poured_at IS NOT NULL OR OLD.removed_at IS NOT NULL
      OR (SELECT state FROM tabs WHERE id = NEW.tab_id) IS NOT 'open'
    BEGIN SELECT RAISE(ABORT, 'a requested drink is poured once, on an open tab'); END;`);
  // Bar preferences (manager → Preferences). Every one is enforced by the server.
  addColumn('venue_config', 'id_check', "TEXT NOT NULL DEFAULT 'bartender' CHECK(id_check IN ('bartender','door'))");
  addColumn('venue_config', 'rounds_enabled', 'INTEGER NOT NULL DEFAULT 1 CHECK(rounds_enabled IN (0, 1))');
  addColumn('venue_config', 'tab_self_order', 'INTEGER NOT NULL DEFAULT 1 CHECK(tab_self_order IN (0, 1))');
  addColumn('venue_config', 'tab_saved_cards', 'INTEGER NOT NULL DEFAULT 1 CHECK(tab_saved_cards IN (0, 1))');
  addColumn('venue_config', 'walkout_close', 'INTEGER NOT NULL DEFAULT 1 CHECK(walkout_close IN (0, 1))');
  addColumn('venue_config', 'pickup_scan', 'INTEGER NOT NULL DEFAULT 0 CHECK(pickup_scan IN (0, 1))');
  addColumn('venue_config', 'allow_transfers', 'INTEGER NOT NULL DEFAULT 1 CHECK(allow_transfers IN (0, 1))');
  addColumn('venue_config', 'max_open_rounds', 'INTEGER NOT NULL DEFAULT 3 CHECK(max_open_rounds BETWEEN 1 AND 5)');
  addColumn('venue_config', 'bar_seats', 'INTEGER NOT NULL DEFAULT 0 CHECK(bar_seats BETWEEN 0 AND 60)');
  addColumn('venue_config', 'table_count', 'INTEGER NOT NULL DEFAULT 0 CHECK(table_count BETWEEN 0 AND 60)');
  // "Rounds to claim" order (docs/superpowers/specs/2026-12-11-claim-ranking-design.md): head starts and VIPs, per bar.
  addColumn('venue_config', 'claim_ranking', "TEXT NOT NULL DEFAULT 'smart' CHECK(claim_ranking IN ('smart', 'fifo'))");
  addColumn('venue_config', 'vip_head_start', 'INTEGER NOT NULL DEFAULT 5 CHECK(vip_head_start BETWEEN 0 AND 15)');
  addColumn('venue_config', 'tip_head_start', 'INTEGER NOT NULL DEFAULT 2 CHECK(tip_head_start BETWEEN 0 AND 10)');
  addColumn('venue_config', 'big_tip_bps', 'INTEGER NOT NULL DEFAULT 2500 CHECK(big_tip_bps BETWEEN 1500 AND 5000)');
  db.exec(`CREATE TABLE IF NOT EXISTS venue_vips (venue_id TEXT NOT NULL, customer_id TEXT NOT NULL, name TEXT NOT NULL,
    marked_by TEXT NOT NULL, marked_at INTEGER NOT NULL, PRIMARY KEY (venue_id, customer_id))`);
  // What a bartender may do beyond the basics, set per person by a manager (docs/superpowers/specs/2026-12-11-bartender-app-strategy.md
  // §9). Limits are whole cents; NULL means no limit. Every change is also an event.
  db.exec(`CREATE TABLE IF NOT EXISTS staff_grants (venue_id TEXT NOT NULL, user_id TEXT NOT NULL,
    grant_name TEXT NOT NULL CHECK(grant_name IN ('refund','eighty_six','undo_others','history_all')),
    per_order INTEGER CHECK(per_order IS NULL OR per_order > 0), per_shift INTEGER CHECK(per_shift IS NULL OR per_shift > 0),
    set_by TEXT NOT NULL, set_at INTEGER NOT NULL, PRIMARY KEY (venue_id, user_id, grant_name)) STRICT`);
  // A manager's tools for a guest at one bar (docs/superpowers/specs/2026-12-11-manager-dashboard-disputes-design.md §2).
  // Guest disputes are the guest's own "something went wrong" (bank chargebacks live in `disputes`). One open per round; no
  // time limit (owner decision). Notes are append-only. A block stops new rounds and tabs at this bar until lifted; its history
  // is in the event journal. A remake asks a bartender to make a served round again: no money moves.
  db.exec(`
    CREATE TABLE IF NOT EXISTS guest_disputes (
      id TEXT PRIMARY KEY, venue_id TEXT NOT NULL, customer_id TEXT NOT NULL, order_id TEXT NOT NULL REFERENCES orders(id),
      kind TEXT NOT NULL CHECK(kind IN ('wrong_drink','never_got','charged_twice','other')), note TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL CHECK(state IN ('open','closed')), outcome TEXT CHECK(outcome IS NULL OR outcome IN ('refunded','remade','no_action')),
      outcome_note TEXT, opened_at INTEGER NOT NULL, closed_at INTEGER, closed_by TEXT,
      CHECK((state = 'open') = (outcome IS NULL))) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_open_guest_dispute ON guest_disputes(order_id) WHERE state = 'open';
    CREATE INDEX IF NOT EXISTS guest_disputes_by_order ON guest_disputes(order_id, opened_at);
    CREATE TRIGGER IF NOT EXISTS keep_guest_disputes BEFORE DELETE ON guest_disputes BEGIN SELECT RAISE(ABORT, 'guest disputes are never deleted'); END;
    CREATE TABLE IF NOT EXISTS guest_notes (
      id TEXT PRIMARY KEY, venue_id TEXT NOT NULL, customer_id TEXT NOT NULL, order_id TEXT, author_id TEXT NOT NULL,
      body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 500), created_at INTEGER NOT NULL) STRICT;
    CREATE TRIGGER IF NOT EXISTS keep_guest_notes BEFORE DELETE ON guest_notes BEGIN SELECT RAISE(ABORT, 'guest notes are never deleted'); END;
    CREATE TRIGGER IF NOT EXISTS sealed_guest_notes BEFORE UPDATE ON guest_notes BEGIN SELECT RAISE(ABORT, 'guest notes are never edited'); END;
    CREATE TABLE IF NOT EXISTS guest_blocks (
      venue_id TEXT NOT NULL, customer_id TEXT NOT NULL, reason TEXT NOT NULL, blocked_by TEXT NOT NULL, blocked_at INTEGER NOT NULL,
      PRIMARY KEY (venue_id, customer_id)) STRICT;
    CREATE TABLE IF NOT EXISTS remakes (
      id TEXT PRIMARY KEY, venue_id TEXT NOT NULL, order_id TEXT NOT NULL REFERENCES orders(id), reason TEXT NOT NULL,
      requested_by TEXT NOT NULL, requested_at INTEGER NOT NULL, done_by TEXT, done_at INTEGER) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_open_remake ON remakes(order_id) WHERE done_at IS NULL;
    CREATE TABLE IF NOT EXISTS guest_comps (
      id TEXT PRIMARY KEY, venue_id TEXT NOT NULL, customer_id TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount BETWEEN 1 AND 10000),
      reason TEXT NOT NULL, granted_by TEXT NOT NULL, granted_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      order_id TEXT REFERENCES orders(id), applied INTEGER CHECK(applied IS NULL OR applied > 0), revoked_at INTEGER, revoked_by TEXT) STRICT;
    CREATE INDEX IF NOT EXISTS guest_comps_by_guest ON guest_comps(venue_id, customer_id);
    CREATE TRIGGER IF NOT EXISTS keep_guest_comps BEFORE DELETE ON guest_comps BEGIN SELECT RAISE(ABORT, 'comps are never deleted'); END;
  `);
  // Monitoring (src/alerts.mjs). A manager's phone can subscribe to alerts; guests' subscriptions stay 'customer'.
  addColumn('push_subscriptions', 'role', "TEXT NOT NULL DEFAULT 'customer' CHECK(role IN ('customer','manager'))");
  // One row per alert condition, so a restart neither re-sends open alerts nor forgets to say when they clear.
  // members: short hashes of what the condition covers (never ids in clear), so a new item can be spotted.
  db.exec(`
    CREATE TABLE IF NOT EXISTS ops_alerts (
      key TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      venue_id TEXT,
      state TEXT NOT NULL CHECK(state IN ('open','resolved')),
      opened_at INTEGER NOT NULL,
      next_at INTEGER,
      resolved_at INTEGER,
      members TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(members)),
      updated_at INTEGER NOT NULL
    ) STRICT;
  `);
  // Snapshot triggers are rebuilt so they always cover columns added by migrations.
  transaction(db, () => db.exec(`
    DROP TRIGGER IF EXISTS immutable_line_snapshot;
    CREATE TRIGGER immutable_line_snapshot BEFORE UPDATE OF id, order_id, position, item_id, name, unit_price, prep_seconds, modifier, external_item_id ON order_lines
      BEGIN SELECT RAISE(ABORT, 'price snapshot is immutable'); END;
    DROP TRIGGER IF EXISTS immutable_order_routing;
    CREATE TRIGGER immutable_order_routing BEFORE UPDATE OF business_date, pos_route ON orders
      WHEN (OLD.business_date IS NOT NULL AND NEW.business_date IS NOT OLD.business_date)
        OR (OLD.pos_route IS NOT NULL AND NEW.pos_route IS NOT OLD.pos_route)
      BEGIN SELECT RAISE(ABORT, 'business date is immutable'); END;
    DROP TRIGGER IF EXISTS immutable_customer_names;
    CREATE TRIGGER immutable_customer_names BEFORE UPDATE OF customer_first_name, customer_last_name ON orders
      BEGIN SELECT RAISE(ABORT, 'customer name is immutable'); END;
    DROP TRIGGER IF EXISTS immutable_order_tab;
    CREATE TRIGGER immutable_order_tab BEFORE UPDATE OF tab_id ON orders
      BEGIN SELECT RAISE(ABORT, 'order snapshot is immutable'); END;
    -- One bar per record (docs/superpowers/specs/2026-12-11-multi-bar-safety-design.md, layer 8). Whatever the code above
    -- does, the database refuses a row whose bar differs from the order, tab or close-out it belongs to.
    DROP TRIGGER IF EXISTS one_bar_event;
    CREATE TRIGGER one_bar_event BEFORE INSERT ON events
      WHEN NEW.order_id IS NOT NULL AND (SELECT venue_id FROM orders WHERE id = NEW.order_id) IS NOT NEW.venue_id
      BEGIN SELECT RAISE(ABORT, 'record belongs to another bar'); END;
    DROP TRIGGER IF EXISTS one_bar_payment;
    CREATE TRIGGER one_bar_payment BEFORE INSERT ON payment_operations
      WHEN json_extract(NEW.params, '$.venueId') IS NOT (SELECT venue_id FROM orders WHERE id = NEW.order_id)
      BEGIN SELECT RAISE(ABORT, 'record belongs to another bar'); END;
    DROP TRIGGER IF EXISTS one_bar_tab_operation;
    CREATE TRIGGER one_bar_tab_operation BEFORE INSERT ON tab_operations
      WHEN json_extract(NEW.params, '$.venueId') IS NOT (SELECT venue_id FROM tabs WHERE id = NEW.tab_id)
      BEGIN SELECT RAISE(ABORT, 'record belongs to another bar'); END;
    DROP TRIGGER IF EXISTS one_bar_tab_order;
    CREATE TRIGGER one_bar_tab_order BEFORE INSERT ON orders
      WHEN NEW.tab_id IS NOT NULL AND (SELECT venue_id FROM tabs WHERE id = NEW.tab_id) IS NOT NEW.venue_id
      BEGIN SELECT RAISE(ABORT, 'record belongs to another bar'); END;
    DROP TRIGGER IF EXISTS one_bar_pos_request;
    CREATE TRIGGER one_bar_pos_request BEFORE INSERT ON outbox
      WHEN json_extract(NEW.params, '$.venueId') IS NOT (SELECT venue_id FROM orders WHERE id = NEW.order_id)
      BEGIN SELECT RAISE(ABORT, 'record belongs to another bar'); END;
    DROP TRIGGER IF EXISTS one_bar_closeout_member;
    CREATE TRIGGER one_bar_closeout_member BEFORE INSERT ON closeout_members
      WHEN (SELECT venue_id FROM closeouts WHERE id = NEW.closeout_id) IS NOT NEW.venue_id
      BEGIN SELECT RAISE(ABORT, 'record belongs to another bar'); END;
    DROP TRIGGER IF EXISTS immutable_operation_date;
    CREATE TRIGGER immutable_operation_date BEFORE UPDATE OF business_date ON payment_operations
      WHEN OLD.business_date IS NOT NULL AND NEW.business_date IS NOT OLD.business_date
      BEGIN SELECT RAISE(ABORT, 'business date is immutable'); END;
    DROP TRIGGER IF EXISTS balanced_order_money;
    ${balancedOrderMoney}
  `));
  return db;
}
