import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS stations (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  service TEXT NOT NULL,
  account_label TEXT,
  expected_ip TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('unconfigured', 'active', 'disabled', 'blocked')),
  token_hash TEXT NOT NULL UNIQUE,
  config_enc TEXT,
  config_iv TEXT,
  config_tag TEXT,
  observed_ip TEXT,
  ip_verified_at INTEGER,
  last_heartbeat_at INTEGER,
  agent_version TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stations_service ON stations(service);

CREATE TABLE IF NOT EXISTS tickets (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  member_id TEXT NOT NULL REFERENCES members(id),
  service TEXT NOT NULL,
  purpose TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('waiting', 'assigned', 'expired', 'cancelled')),
  enqueued_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (member_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_tickets_queue ON tickets(service, state, seq);
CREATE INDEX IF NOT EXISTS idx_tickets_member ON tickets(member_id, state);
CREATE UNIQUE INDEX IF NOT EXISTS uq_tickets_waiting_member_service
  ON tickets(member_id, service) WHERE state = 'waiting';

CREATE TABLE IF NOT EXISTS leases (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  station_id TEXT NOT NULL REFERENCES stations(id),
  member_id TEXT NOT NULL REFERENCES members(id),
  state TEXT NOT NULL CHECK (state IN ('active', 'released', 'expired', 'revoked')),
  purpose TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  token_enc TEXT,
  token_iv TEXT,
  token_tag TEXT,
  token_delivered INTEGER NOT NULL DEFAULT 0 CHECK (token_delivered IN (0, 1)),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_renewed_at INTEGER NOT NULL,
  ended_at INTEGER,
  end_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_leases_state_expiry ON leases(state, expires_at);
CREATE INDEX IF NOT EXISTS idx_leases_station ON leases(station_id, state);
CREATE INDEX IF NOT EXISTS idx_leases_member ON leases(member_id, state);
CREATE INDEX IF NOT EXISTS idx_leases_ticket ON leases(ticket_id);
-- Hard invariants: one active lease per station and per member, even under bugs/races.
CREATE UNIQUE INDEX IF NOT EXISTS uq_leases_active_station
  ON leases(station_id) WHERE state = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS uq_leases_active_member
  ON leases(member_id) WHERE state = 'active';

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  result TEXT NOT NULL,
  details TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);
`;

const STATION_COLUMNS = new Set([
  'label',
  'service',
  'account_label',
  'expected_ip',
  'status',
  'token_hash',
  'config_enc',
  'config_iv',
  'config_tag',
  'observed_ip',
  'ip_verified_at',
  'last_heartbeat_at',
  'agent_version',
  'updated_at',
]);

const LEASE_COLUMNS = new Set([
  'state',
  'expires_at',
  'last_renewed_at',
  'ended_at',
  'end_reason',
  'token_enc',
  'token_iv',
  'token_tag',
  'token_delivered',
]);

const LEASE_STATES = new Set(['active', 'released', 'expired', 'revoked']);

function normalizeBind(value) {
  if (value === undefined) throw new Error('SQLite binding must not be undefined.');
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

/**
 * Small synchronous data-access layer around node:sqlite's DatabaseSync.
 * All SQL is parameterized; dynamic UPDATE helpers only allow whitelisted columns.
 */
export class Store {
  constructor(dbPath) {
    this.db = new DatabaseSync(dbPath);
    this.statements = new Map();
    this.closed = false;
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec(SCHEMA);
  }

  _prepare(sql) {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  exec(sql) {
    this.db.exec(sql);
  }

  run(sql, ...params) {
    return this._prepare(sql).run(...params);
  }

  get(sql, ...params) {
    return this._prepare(sql).get(...params);
  }

  all(sql, ...params) {
    return this._prepare(sql).all(...params);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.statements.clear();
    this.db.close();
  }

  // ---------------------------------------------------------------- members

  insertMember({ id, name, tokenHash, enabled, createdAt }) {
    this.run(
      'INSERT INTO members (id, name, token_hash, enabled, created_at) VALUES (?, ?, ?, ?, ?)',
      id,
      name,
      tokenHash,
      enabled ? 1 : 0,
      createdAt,
    );
  }

  getMemberById(id) {
    return this.get('SELECT * FROM members WHERE id = ?', id) ?? null;
  }

  getMemberByTokenHash(tokenHash) {
    return this.get('SELECT * FROM members WHERE token_hash = ?', tokenHash) ?? null;
  }

  listMembers() {
    return this.all('SELECT * FROM members ORDER BY created_at ASC, id ASC');
  }

  setMemberName(id, name) {
    return this.run('UPDATE members SET name = ? WHERE id = ?', name, id);
  }

  setMemberEnabled(id, enabled) {
    return this.run('UPDATE members SET enabled = ? WHERE id = ?', enabled ? 1 : 0, id);
  }

  // --------------------------------------------------------------- stations

  insertStation({
    id,
    label,
    service,
    accountLabel,
    expectedIp,
    status,
    tokenHash,
    configEnc,
    configIv,
    configTag,
    createdAt,
    updatedAt,
  }) {
    this.run(
      `INSERT INTO stations
        (id, label, service, account_label, expected_ip, status, token_hash,
         config_enc, config_iv, config_tag, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      label,
      service,
      accountLabel,
      expectedIp,
      status,
      tokenHash,
      configEnc,
      configIv,
      configTag,
      createdAt,
      updatedAt,
    );
  }

  getStationById(id) {
    return this.get('SELECT * FROM stations WHERE id = ?', id) ?? null;
  }

  getStationByTokenHash(tokenHash) {
    return this.get('SELECT * FROM stations WHERE token_hash = ?', tokenHash) ?? null;
  }

  listStations() {
    return this.all('SELECT * FROM stations ORDER BY service ASC, created_at ASC, id ASC');
  }

  /** SQL mirror of the assignability guard. minVerifiedAt = now - ipFreshMs. */
  findEligibleStation(service, minVerifiedAt) {
    return (
      this.get(
        `SELECT s.* FROM stations s
          WHERE s.service = ?
            AND s.status = 'active'
            AND s.expected_ip IS NOT NULL
            AND s.observed_ip = s.expected_ip
            AND s.ip_verified_at IS NOT NULL
            AND s.ip_verified_at >= ?
            AND NOT EXISTS (SELECT 1 FROM leases l WHERE l.station_id = s.id AND l.state = 'active')
          ORDER BY s.created_at ASC, s.id ASC
          LIMIT 1`,
        service,
        minVerifiedAt,
      ) ?? null
    );
  }

  listEligibleStations(service, minVerifiedAt) {
    return this.all(
      `SELECT s.* FROM stations s
        WHERE s.service = ?
          AND s.status = 'active'
          AND s.expected_ip IS NOT NULL
          AND s.observed_ip = s.expected_ip
          AND s.ip_verified_at IS NOT NULL
          AND s.ip_verified_at >= ?
          AND NOT EXISTS (SELECT 1 FROM leases l WHERE l.station_id = s.id AND l.state = 'active')
        ORDER BY s.created_at ASC, s.id ASC`,
      service,
      minVerifiedAt,
    );
  }

  updateStation(id, fields) {
    const keys = Object.keys(fields);
    if (keys.length === 0) return { changes: 0 };
    for (const key of keys) {
      if (!STATION_COLUMNS.has(key)) throw new Error(`Unexpected stations column: ${key}`);
    }
    const assignments = keys.map((key) => `${key} = ?`).join(', ');
    const values = keys.map((key) => normalizeBind(fields[key]));
    return this.run(`UPDATE stations SET ${assignments} WHERE id = ?`, ...values, id);
  }

  // ---------------------------------------------------------------- tickets

  insertTicket({ id, memberId, service, purpose, idempotencyKey, state, enqueuedAt, updatedAt }) {
    const result = this.run(
      `INSERT INTO tickets (id, member_id, service, purpose, idempotency_key, state, enqueued_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      memberId,
      service,
      purpose,
      idempotencyKey,
      state,
      enqueuedAt,
      updatedAt,
    );
    return { seq: Number(result.lastInsertRowid) };
  }

  getTicketById(id) {
    return this.get('SELECT * FROM tickets WHERE id = ?', id) ?? null;
  }

  getTicketByIdempotency(memberId, idempotencyKey) {
    return (
      this.get('SELECT * FROM tickets WHERE member_id = ? AND idempotency_key = ?', memberId, idempotencyKey) ?? null
    );
  }

  getWaitingTicketByMemberService(memberId, service) {
    return (
      this.get(
        "SELECT * FROM tickets WHERE member_id = ? AND service = ? AND state = 'waiting'",
        memberId,
        service,
      ) ?? null
    );
  }

  listWaitingForService(service) {
    return this.all("SELECT * FROM tickets WHERE service = ? AND state = 'waiting' ORDER BY seq ASC", service);
  }

  listWaitingTicketsByMember(memberId) {
    return this.all("SELECT * FROM tickets WHERE member_id = ? AND state = 'waiting' ORDER BY seq ASC", memberId);
  }

  listWaitingServices() {
    return this.all("SELECT DISTINCT service FROM tickets WHERE state = 'waiting' ORDER BY service ASC");
  }

  countWaitingForService(service) {
    return this.get("SELECT COUNT(*) AS c FROM tickets WHERE service = ? AND state = 'waiting'", service).c;
  }

  listWaitingCounts() {
    return this.all("SELECT service, COUNT(*) AS c FROM tickets WHERE state = 'waiting' GROUP BY service");
  }

  getWaitingPosition(service, seq) {
    return this.get(
      "SELECT COUNT(*) AS c FROM tickets WHERE service = ? AND state = 'waiting' AND seq <= ?",
      service,
      seq,
    ).c;
  }

  updateTicketState(id, state, updatedAt) {
    return this.run('UPDATE tickets SET state = ?, updated_at = ? WHERE id = ?', state, updatedAt, id);
  }

  listQueueEntries() {
    return this.all(
      `SELECT t.id, t.service, t.member_id, t.purpose, t.enqueued_at, m.name AS member_name,
              ROW_NUMBER() OVER (PARTITION BY t.service ORDER BY t.seq ASC) AS position
         FROM tickets t
         JOIN members m ON m.id = t.member_id
        WHERE t.state = 'waiting'
        ORDER BY t.service ASC, t.seq ASC`,
    );
  }

  // ----------------------------------------------------------------- leases

  insertLease({
    id,
    ticketId,
    stationId,
    memberId,
    state,
    purpose,
    tokenHash,
    tokenEnc,
    tokenIv,
    tokenTag,
    tokenDelivered,
    createdAt,
    expiresAt,
    lastRenewedAt,
  }) {
    this.run(
      `INSERT INTO leases
        (id, ticket_id, station_id, member_id, state, purpose, token_hash,
         token_enc, token_iv, token_tag, token_delivered, created_at, expires_at, last_renewed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      ticketId,
      stationId,
      memberId,
      state,
      purpose,
      tokenHash,
      tokenEnc,
      tokenIv,
      tokenTag,
      tokenDelivered ? 1 : 0,
      createdAt,
      expiresAt,
      lastRenewedAt,
    );
  }

  getLeaseById(id) {
    return this.get('SELECT * FROM leases WHERE id = ?', id) ?? null;
  }

  getActiveLeaseByTicket(ticketId) {
    return this.get("SELECT * FROM leases WHERE ticket_id = ? AND state = 'active'", ticketId) ?? null;
  }

  getLatestLeaseByTicket(ticketId) {
    return this.get('SELECT * FROM leases WHERE ticket_id = ? ORDER BY created_at DESC, id DESC LIMIT 1', ticketId) ?? null;
  }

  getActiveLeaseByStation(stationId) {
    return this.get("SELECT * FROM leases WHERE station_id = ? AND state = 'active'", stationId) ?? null;
  }

  getActiveLeaseByMember(memberId) {
    return this.get("SELECT * FROM leases WHERE member_id = ? AND state = 'active'", memberId) ?? null;
  }

  listActiveLeases() {
    return this.all("SELECT * FROM leases WHERE state = 'active' ORDER BY created_at ASC, id ASC");
  }

  listDueActiveLeases(now) {
    return this.all("SELECT * FROM leases WHERE state = 'active' AND expires_at <= ? ORDER BY expires_at ASC, id ASC", now);
  }

  /** Admin listing with display joins. No token hash or ciphertext is returned by the caller. */
  listLeases(state = null) {
    if (state) {
      if (!LEASE_STATES.has(state)) throw new Error(`Unexpected lease state: ${state}`);
      return this.all(
        `SELECT l.*, m.name AS member_name, s.label AS station_label, s.service AS station_service
           FROM leases l
           JOIN members m ON m.id = l.member_id
           JOIN stations s ON s.id = l.station_id
          WHERE l.state = ?
          ORDER BY l.created_at DESC, l.id DESC`,
        state,
      );
    }
    return this.all(
      `SELECT l.*, m.name AS member_name, s.label AS station_label, s.service AS station_service
         FROM leases l
         JOIN members m ON m.id = l.member_id
         JOIN stations s ON s.id = l.station_id
        ORDER BY l.created_at DESC, l.id DESC`,
    );
  }

  updateLease(id, fields) {
    const keys = Object.keys(fields);
    if (keys.length === 0) return { changes: 0 };
    for (const key of keys) {
      if (!LEASE_COLUMNS.has(key)) throw new Error(`Unexpected leases column: ${key}`);
    }
    const assignments = keys.map((key) => `${key} = ?`).join(', ');
    const values = keys.map((key) => normalizeBind(fields[key]));
    return this.run(`UPDATE leases SET ${assignments} WHERE id = ?`, ...values, id);
  }

  markLeaseTokenDelivered(id) {
    return this.run(
      'UPDATE leases SET token_delivered = 1, token_enc = NULL, token_iv = NULL, token_tag = NULL WHERE id = ?',
      id,
    );
  }

  // ------------------------------------------------------------------ audit

  insertAudit({ at, actorType, actorId = null, action, targetType = null, targetId = null, result, details = null }) {
    this.run(
      `INSERT INTO audit_log (at, actor_type, actor_id, action, target_type, target_id, result, details)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      at,
      actorType,
      actorId,
      action,
      targetType,
      targetId,
      result,
      details === null ? null : JSON.stringify(details),
    );
  }

  listAudit(limit = 100) {
    return this.all('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?', limit);
  }
}

export function openStore(dbPath) {
  return new Store(dbPath);
}
