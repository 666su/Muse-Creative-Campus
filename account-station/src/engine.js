import {
  DEFAULT_IP_FRESH_MS,
  DEFAULT_LEASE_MAX_TTL_MS,
  DEFAULT_LEASE_TTL_MS,
} from './config.js';
import { HttpError, forbidden, notFound } from './errors.js';
import { hashToken, issueToken, newId, sanitizeForAudit } from './security.js';
import { leaseTokenAad, stationConfigAad } from './vault.js';

function iso(ms) {
  return ms === null || ms === undefined ? null : new Date(ms).toISOString();
}

function publicStationRef(station) {
  return station ? { id: station.id, label: station.label, service: station.service } : null;
}

/**
 * Business logic for members, stations, FIFO tickets, leases, IP verification,
 * expiry sweeps and audit. All state transitions run inside synchronous SQLite
 * transactions (BEGIN IMMEDIATE ... COMMIT), so assignments are atomic and
 * survive process restarts.
 */
export class Engine {
  constructor({
    store,
    vault,
    now = Date.now,
    leaseTtlMs = DEFAULT_LEASE_TTL_MS,
    leaseMaxTtlMs = DEFAULT_LEASE_MAX_TTL_MS,
    ipFreshMs = DEFAULT_IP_FRESH_MS,
  }) {
    if (!store || !vault) throw new Error('Engine requires a store and a vault.');
    if (typeof now !== 'function') throw new Error('Engine now must be a function returning epoch milliseconds.');
    if (!Number.isSafeInteger(leaseTtlMs) || leaseTtlMs <= 0) throw new Error('leaseTtlMs must be a positive integer.');
    if (!Number.isSafeInteger(leaseMaxTtlMs) || leaseMaxTtlMs < leaseTtlMs) {
      throw new Error('leaseMaxTtlMs must be an integer greater than or equal to leaseTtlMs.');
    }
    if (!Number.isSafeInteger(ipFreshMs) || ipFreshMs <= 0) throw new Error('ipFreshMs must be a positive integer.');
    this.store = store;
    this.vault = vault;
    this.now = now;
    this.leaseTtlMs = leaseTtlMs;
    this.leaseMaxTtlMs = leaseMaxTtlMs;
    this.ipFreshMs = ipFreshMs;
    this._inTx = false;
  }

  // ------------------------------------------------------------- primitives

  _tx(fn) {
    if (this._inTx) return fn();
    this.store.exec('BEGIN IMMEDIATE');
    this._inTx = true;
    try {
      const result = fn();
      this.store.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.store.exec('ROLLBACK');
      } catch {
        /* ignore rollback failure */
      }
      throw err;
    } finally {
      this._inTx = false;
    }
  }

  _audit({ actorType, actorId = null, action, targetType = null, targetId = null, result, details = null }) {
    this.store.insertAudit({
      at: this.now(),
      actorType,
      actorId,
      action,
      targetType,
      targetId,
      result,
      details: details === null ? null : sanitizeForAudit(details),
    });
  }

  // -------------------------------------------------------------- view maps

  _memberView(row) {
    return {
      id: row.id,
      name: row.name,
      enabled: Boolean(row.enabled),
      createdAt: iso(row.created_at),
    };
  }

  _leaseView(row) {
    return {
      id: row.id,
      ticketId: row.ticket_id,
      stationId: row.station_id,
      memberId: row.member_id,
      purpose: row.purpose,
      state: row.state,
      createdAt: iso(row.created_at),
      expiresAt: iso(row.expires_at),
      lastRenewedAt: iso(row.last_renewed_at),
      endedAt: iso(row.ended_at),
      endReason: row.end_reason,
      tokenDelivered: Boolean(row.token_delivered),
    };
  }

  _stationConfigStatus(station) {
    if (!station.config_enc || !station.config_iv || !station.config_tag) {
      return { accountSecretSet: false, proxyUrlSet: false, readable: false };
    }
    try {
      const config = this.vault.decryptJson(
        { iv: station.config_iv, tag: station.config_tag, ciphertext: station.config_enc },
        stationConfigAad(station.id),
      );
      return {
        accountSecretSet: config.accountSecret !== null && config.accountSecret !== undefined,
        proxyUrlSet: config.proxyUrl !== null && config.proxyUrl !== undefined,
        readable: true,
      };
    } catch {
      return { accountSecretSet: null, proxyUrlSet: null, readable: false };
    }
  }

  _stationView(row, now = this.now()) {
    const fresh = this._isFresh(row, now);
    return {
      id: row.id,
      label: row.label,
      service: row.service,
      accountLabel: row.account_label,
      expectedIp: row.expected_ip,
      status: row.status,
      observedIp: row.observed_ip,
      ipVerifiedAt: iso(row.ip_verified_at),
      lastHeartbeatAt: iso(row.last_heartbeat_at),
      agentVersion: row.agent_version,
      heartbeatFresh: fresh,
      assignable: fresh,
      configStatus: this._stationConfigStatus(row),
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
    };
  }

  /** The single source of truth for IP-guard eligibility. */
  _isFresh(station, now) {
    return (
      station.status === 'active' &&
      Boolean(station.expected_ip) &&
      station.observed_ip === station.expected_ip &&
      station.ip_verified_at !== null &&
      station.ip_verified_at !== undefined &&
      now - station.ip_verified_at <= this.ipFreshMs
    );
  }

  _readStationConfig(station) {
    if (!station.config_enc || !station.config_iv || !station.config_tag) {
      return { accountSecret: null, proxyUrl: null };
    }
    const config = this.vault.decryptJson(
      { iv: station.config_iv, tag: station.config_tag, ciphertext: station.config_enc },
      stationConfigAad(station.id),
    );
    return { accountSecret: config.accountSecret ?? null, proxyUrl: config.proxyUrl ?? null };
  }

  _waitingPayload(ticket, extra = {}) {
    return {
      ticketId: ticket.id,
      state: 'waiting',
      service: ticket.service,
      purpose: ticket.purpose,
      position: this.store.getWaitingPosition(ticket.service, ticket.seq),
      enqueuedAt: iso(ticket.enqueued_at),
      ...extra,
    };
  }

  /**
   * Build a ticket payload. For an assigned ticket, if the lease token has not
   * been delivered yet and allowDelivery is true, decrypt it, mark it delivered
   * and clear the ciphertext in the same transaction. Subsequent calls omit it.
   */
  _ticketPayload(ticket, allowDelivery) {
    if (ticket.state === 'waiting') return this._waitingPayload(ticket);

    if (ticket.state === 'assigned') {
      let lease = this.store.getActiveLeaseByTicket(ticket.id);
      if (lease) {
        let leaseToken;
        if (allowDelivery && !lease.token_delivered) {
          if (!lease.token_enc || !lease.token_iv || !lease.token_tag) {
            throw new Error('Lease token ciphertext is unavailable for an undelivered active lease.');
          }
          leaseToken = this.vault.decrypt(
            { iv: lease.token_iv, tag: lease.token_tag, ciphertext: lease.token_enc },
            leaseTokenAad(lease.id),
          );
          this.store.markLeaseTokenDelivered(lease.id);
          lease = this.store.getLeaseById(lease.id);
        }
        const station = this.store.getStationById(lease.station_id);
        return {
          ticketId: ticket.id,
          state: 'assigned',
          service: ticket.service,
          purpose: ticket.purpose,
          position: null,
          enqueuedAt: iso(ticket.enqueued_at),
          lease: this._leaseView(lease),
          station: publicStationRef(station),
          ...(leaseToken !== undefined ? { leaseToken } : {}),
        };
      }
      // Inconsistent row (assigned ticket without active lease): report expired, never leak a token.
    }

    const lease = this.store.getLatestLeaseByTicket(ticket.id);
    const station = lease ? this.store.getStationById(lease.station_id) : null;
    return {
      ticketId: ticket.id,
      state: ticket.state === 'cancelled' ? 'cancelled' : 'expired',
      service: ticket.service,
      purpose: ticket.purpose,
      position: null,
      enqueuedAt: iso(ticket.enqueued_at),
      lease: lease ? this._leaseView(lease) : null,
      station: publicStationRef(station),
    };
  }

  // ------------------------------------------------------- lease transitions

  _createLeaseForTicket(ticket, station, now, { deliverNow, actorType, actorId }) {
    const leaseId = newId('lse');
    const token = issueToken('lease');
    const expiresAt = now + this.leaseTtlMs;
    let tokenEnc = null;
    let tokenIv = null;
    let tokenTag = null;
    if (!deliverNow) {
      const encrypted = this.vault.encrypt(token, leaseTokenAad(leaseId));
      tokenEnc = encrypted.ciphertext;
      tokenIv = encrypted.iv;
      tokenTag = encrypted.tag;
    }
    this.store.updateTicketState(ticket.id, 'assigned', now);
    this.store.insertLease({
      id: leaseId,
      ticketId: ticket.id,
      stationId: station.id,
      memberId: ticket.member_id,
      state: 'active',
      purpose: ticket.purpose,
      tokenHash: hashToken(token),
      tokenEnc,
      tokenIv,
      tokenTag,
      tokenDelivered: deliverNow,
      createdAt: now,
      expiresAt,
      lastRenewedAt: now,
    });
    this._audit({
      actorType,
      actorId,
      action: 'lease.assigned',
      targetType: 'lease',
      targetId: leaseId,
      result: 'active',
      details: {
        leaseId,
        ticketId: ticket.id,
        stationId: station.id,
        memberId: ticket.member_id,
        service: station.service,
        expiresAt: iso(expiresAt),
        delivery: deliverNow ? 'direct' : 'queued',
      },
    });
    return { leaseRow: this.store.getLeaseById(leaseId), plainToken: deliverNow ? token : null };
  }

  _revokeLease(lease, now, { state = 'revoked', reason, actorType, actorId, action = 'lease.revoked', result = 'revoked' }) {
    this.store.updateLease(lease.id, {
      state,
      ended_at: now,
      end_reason: reason,
      token_enc: null,
      token_iv: null,
      token_tag: null,
    });
    this.store.updateTicketState(lease.ticket_id, 'expired', now);
    this._audit({
      actorType,
      actorId,
      action,
      targetType: 'lease',
      targetId: lease.id,
      result,
      details: { leaseId: lease.id, ticketId: lease.ticket_id, stationId: lease.station_id, memberId: lease.member_id, reason },
    });
  }

  _expireLease(lease, now) {
    this.store.updateLease(lease.id, {
      state: 'expired',
      ended_at: now,
      end_reason: 'ttl',
      token_enc: null,
      token_iv: null,
      token_tag: null,
    });
    this.store.updateTicketState(lease.ticket_id, 'expired', now);
    this._audit({
      actorType: 'system',
      actorId: null,
      action: 'lease.expired',
      targetType: 'lease',
      targetId: lease.id,
      result: 'expired',
      details: { leaseId: lease.id, ticketId: lease.ticket_id, stationId: lease.station_id, memberId: lease.member_id, reason: 'ttl' },
    });
  }

  _cancelWaitingTicket(ticket, now, { reason, actorType, actorId }) {
    this.store.updateTicketState(ticket.id, 'cancelled', now);
    this._audit({
      actorType,
      actorId,
      action: 'ticket.cancelled',
      targetType: 'ticket',
      targetId: ticket.id,
      result: 'cancelled',
      details: { ticketId: ticket.id, service: ticket.service, memberId: ticket.member_id, reason },
    });
  }

  /**
   * Assign waiting tickets for one service to verified, free stations in FIFO
   * order. A ticket whose member already holds an active lease is skipped (and
   * stays waiting) so nobody can ever hold two active leases and the queue does
   * not head-of-line block other members.
   */
  _promoteService(service, now) {
    const stations = this.store.listEligibleStations(service, now - this.ipFreshMs);
    if (stations.length === 0) return [];
    const tickets = this.store.listWaitingForService(service);
    const assigned = [];
    let stationIndex = 0;
    for (const ticket of tickets) {
      if (stationIndex >= stations.length) break;
      const member = this.store.getMemberById(ticket.member_id);
      if (!member || !member.enabled) {
        this._cancelWaitingTicket(ticket, now, { reason: 'member_unavailable', actorType: 'system', actorId: null });
        continue;
      }
      if (this.store.getActiveLeaseByMember(ticket.member_id)) continue;
      const station = stations[stationIndex];
      stationIndex += 1;
      const { leaseRow } = this._createLeaseForTicket(ticket, station, now, {
        deliverNow: false,
        actorType: 'system',
        actorId: null,
      });
      assigned.push({ leaseId: leaseRow.id, ticketId: ticket.id, stationId: station.id, memberId: ticket.member_id });
    }
    return assigned;
  }

  _promoteAll(now) {
    const assigned = [];
    for (const { service } of this.store.listWaitingServices()) {
      assigned.push(...this._promoteService(service, now));
    }
    return assigned;
  }

  /** Expire leases whose TTL elapsed, then FIFO-assign free verified stations. */
  sweep() {
    return this._tx(() => {
      const now = this.now();
      const due = this.store.listDueActiveLeases(now);
      for (const lease of due) this._expireLease(lease, now);
      const assigned = this._promoteAll(now);
      return { expiredLeases: due.map((lease) => lease.id), assigned };
    });
  }

  // ----------------------------------------------------------------- members

  createMember(name) {
    return this._tx(() => {
      const now = this.now();
      const id = newId('mem');
      const token = issueToken('mbr');
      this.store.insertMember({ id, name, tokenHash: hashToken(token), enabled: true, createdAt: now });
      this._audit({
        actorType: 'admin',
        actorId: 'admin',
        action: 'member.created',
        targetType: 'member',
        targetId: id,
        result: 'ok',
        details: { memberId: id, name },
      });
      return { member: this._memberView(this.store.getMemberById(id)), token };
    });
  }

  listMembersAdmin() {
    return { members: this.store.listMembers().map((row) => this._memberView(row)) };
  }

  /**
   * Update a member's display name and/or enabled flag. Disabling cancels all
   * waiting tickets and revokes an active lease (and promotes the next waiter).
   */
  updateMember(memberId, patch) {
    return this._tx(() => {
      const now = this.now();
      const member = this.store.getMemberById(memberId);
      if (!member) throw notFound('member_not_found', 'Member not found.');

      if (patch.name !== undefined) {
        this.store.setMemberName(memberId, patch.name);
        this._audit({
          actorType: 'admin',
          actorId: 'admin',
          action: 'member.renamed',
          targetType: 'member',
          targetId: memberId,
          result: 'ok',
          details: { memberId },
        });
      }

      if (patch.enabled !== undefined && Boolean(member.enabled) !== patch.enabled) {
        this.store.setMemberEnabled(memberId, patch.enabled);
        if (!patch.enabled) {
          let revokedService = null;
          for (const ticket of this.store.listWaitingTicketsByMember(memberId)) {
            this._cancelWaitingTicket(ticket, now, {
              reason: 'member_disabled',
              actorType: 'admin',
              actorId: 'admin',
            });
          }
          const active = this.store.getActiveLeaseByMember(memberId);
          if (active) {
            const station = this.store.getStationById(active.station_id);
            revokedService = station?.service ?? null;
            this._revokeLease(active, now, {
              reason: 'member_disabled',
              actorType: 'admin',
              actorId: 'admin',
            });
          }
          this._audit({
            actorType: 'admin',
            actorId: 'admin',
            action: 'member.disabled',
            targetType: 'member',
            targetId: memberId,
            result: 'disabled',
            details: { memberId },
          });
          if (revokedService) this._promoteService(revokedService, now);
        } else {
          this._audit({
            actorType: 'admin',
            actorId: 'admin',
            action: 'member.enabled',
            targetType: 'member',
            targetId: memberId,
            result: 'enabled',
            details: { memberId },
          });
        }
      }
      return this._memberView(this.store.getMemberById(memberId));
    });
  }

  // ---------------------------------------------------------------- stations

  createStation({ label, service, accountLabel = null, expectedIp, accountSecret = null, proxyUrl = null }) {
    const id = newId('stn');
    const token = issueToken('stn');
    return this._tx(() => {
      const now = this.now();
      const config = { accountSecret: accountSecret ?? null, proxyUrl: proxyUrl ?? null };
      const encrypted = this.vault.encryptJson(config, stationConfigAad(id));
      this.store.insertStation({
        id,
        label,
        service,
        accountLabel,
        expectedIp,
        status: 'unconfigured',
        tokenHash: hashToken(token),
        configEnc: encrypted.ciphertext,
        configIv: encrypted.iv,
        configTag: encrypted.tag,
        createdAt: now,
        updatedAt: now,
      });
      this._audit({
        actorType: 'admin',
        actorId: 'admin',
        action: 'station.created',
        targetType: 'station',
        targetId: id,
        result: 'unconfigured',
        details: { stationId: id, service },
      });
      return { station: this._stationView(this.store.getStationById(id), now), stationToken: token };
    });
  }

  listStationsAdmin() {
    const now = this.now();
    return { stations: this.store.listStations().map((row) => this._stationView(row, now)) };
  }

  rotateStationToken(stationId) {
    return this._tx(() => {
      const now = this.now();
      const station = this.store.getStationById(stationId);
      if (!station) throw notFound('station_not_found', 'Station not found.');
      const token = issueToken('stn');
      this.store.updateStation(stationId, { token_hash: hashToken(token), updated_at: now });
      this._audit({
        actorType: 'admin',
        actorId: 'admin',
        action: 'station.token_rotated',
        targetType: 'station',
        targetId: stationId,
        result: 'ok',
        details: { stationId },
      });
      return { station: this._stationView(this.store.getStationById(stationId), now), stationToken: token };
    });
  }

  /**
   * Admin update. Status "disabled" revokes any active lease. Status
   * "unconfigured" resets verification/unblocks and requires a fresh matching
   * heartbeat. Changing expectedIp clears verification and revokes any active
   * lease (fail closed). Updating accountSecret/proxyUrl only re-encrypts config.
   */
  updateStation(stationId, patch) {
    return this._tx(() => {
      const now = this.now();
      const station = this.store.getStationById(stationId);
      if (!station) throw notFound('station_not_found', 'Station not found.');

      const fields = { updated_at: now };
      if (patch.label !== undefined) fields.label = patch.label;
      if ('accountLabel' in patch) fields.account_label = patch.accountLabel;

      let configUpdated = false;
      if ('accountSecret' in patch || 'proxyUrl' in patch) {
        const config = this._readStationConfig(station);
        if ('accountSecret' in patch) config.accountSecret = patch.accountSecret;
        if ('proxyUrl' in patch) config.proxyUrl = patch.proxyUrl;
        const encrypted = this.vault.encryptJson(
          { accountSecret: config.accountSecret ?? null, proxyUrl: config.proxyUrl ?? null },
          stationConfigAad(station.id),
        );
        fields.config_enc = encrypted.ciphertext;
        fields.config_iv = encrypted.iv;
        fields.config_tag = encrypted.tag;
        configUpdated = true;
      }

      // status: 'disabled' | 'unconfigured' | undefined.
      // enabled: false behaves like 'disabled'; enabled: true keeps an active
      // station active (no destructive reset) and enables any other station as
      // 'unconfigured', which still requires fresh heartbeat verification.
      const mode = patch.enabled === false ? 'disabled' : patch.enabled === true ? 'enable' : patch.status;
      const expectedIpProvided = patch.expectedIp !== undefined;
      const expectedIpChanged = expectedIpProvided && patch.expectedIp !== station.expected_ip;
      if (expectedIpProvided) fields.expected_ip = patch.expectedIp;

      let nextStatus = station.status;
      let resetVerification = false;
      if (mode === 'disabled') {
        nextStatus = 'disabled';
      } else if (mode === 'unconfigured') {
        nextStatus = 'unconfigured';
        resetVerification = true;
      } else if (mode === 'enable' && station.status !== 'active') {
        nextStatus = 'unconfigured';
        resetVerification = true;
      }

      // Recovering a blocked station requires an admin update/reset. If the
      // admin supplies expectedIp while the station is blocked, that also
      // resets the block and forces fresh verification.
      if (expectedIpProvided && (expectedIpChanged || station.status === 'blocked')) {
        resetVerification = true;
        if (mode !== 'disabled' && station.status !== 'disabled') nextStatus = 'unconfigured';
      }

      if (mode === 'disabled') nextStatus = 'disabled';
      fields.status = nextStatus;
      if (resetVerification) {
        fields.observed_ip = null;
        fields.ip_verified_at = null;
        fields.last_heartbeat_at = null;
      }

      const active = this.store.getActiveLeaseByStation(station.id);
      const shouldRevoke = Boolean(active) && (nextStatus === 'disabled' || resetVerification);
      if (shouldRevoke) {
        this._revokeLease(active, now, {
          reason: nextStatus === 'disabled' ? 'station_disabled' : 'station_reset',
          actorType: 'admin',
          actorId: 'admin',
        });
      }

      this.store.updateStation(station.id, fields);
      this._audit({
        actorType: 'admin',
        actorId: 'admin',
        action: 'station.updated',
        targetType: 'station',
        targetId: station.id,
        result: nextStatus,
        details: {
          stationId: station.id,
          fields: Object.keys(patch).sort(),
          status: nextStatus,
          configUpdated,
        },
      });
      if (shouldRevoke) this._promoteService(station.service, now);
      return { station: this._stationView(this.store.getStationById(station.id), now) };
    });
  }

  /**
   * Station heartbeat (station-token auth is checked by the HTTP layer before
   * this call). Matching IP -> active + fresh verification + queue promotion.
   * Any mismatch -> blocked, active lease revoked, audit alert, no fallback.
   * Disabled/blocked stations cannot self-recover through a heartbeat.
   */
  heartbeat(stationId, observedIp, agentVersion = undefined) {
    return this._tx(() => {
      const now = this.now();
      const current = this.store.getStationById(stationId);
      if (!current) throw new HttpError(401, 'unauthorized', 'Invalid station token.');

      if (current.status === 'disabled') {
        this._audit({
          actorType: 'station',
          actorId: current.id,
          action: 'station.heartbeat_rejected',
          targetType: 'station',
          targetId: current.id,
          result: 'rejected',
          details: { stationId: current.id, reason: 'disabled' },
        });
        return { status: 409, body: { error: 'station_disabled', message: 'Station is disabled by an administrator.' } };
      }
      if (current.status === 'blocked') {
        this._audit({
          actorType: 'station',
          actorId: current.id,
          action: 'station.heartbeat_rejected',
          targetType: 'station',
          targetId: current.id,
          result: 'rejected',
          details: { stationId: current.id, reason: 'blocked' },
        });
        return {
          status: 409,
          body: {
            error: 'station_blocked',
            message: 'Station is blocked; an administrator must reset it or update expectedIp before fresh heartbeat verification.',
          },
        };
      }

      const nextAgentVersion = agentVersion !== undefined ? agentVersion : current.agent_version;

      if (observedIp !== current.expected_ip) {
        const active = this.store.getActiveLeaseByStation(current.id);
        this.store.updateStation(current.id, {
          status: 'blocked',
          observed_ip: observedIp,
          ip_verified_at: null,
          last_heartbeat_at: now,
          agent_version: nextAgentVersion,
          updated_at: now,
        });
        let revokedLeaseId = null;
        if (active) {
          revokedLeaseId = active.id;
          this._revokeLease(active, now, {
            reason: 'ip_mismatch',
            actorType: 'station',
            actorId: current.id,
          });
        }
        this._audit({
          actorType: 'station',
          actorId: current.id,
          action: 'station.ip_mismatch',
          targetType: 'station',
          targetId: current.id,
          result: 'blocked',
          details: { stationId: current.id, service: current.service, revokedLeaseId },
        });
        // Waiting tickets remain waiting; only another already-eligible station
        // can serve them. This blocked station is never used as a fallback.
        const assigned = this._promoteService(current.service, now);
        return {
          status: 409,
          body: {
            error: 'ip_mismatch',
            message: 'Observed IP does not match expectedIp; station blocked and any active lease revoked.',
            station: this._stationView(this.store.getStationById(current.id), now),
            revokedLeaseId,
            assignedLeases: assigned.length,
          },
        };
      }

      this.store.updateStation(current.id, {
        status: 'active',
        observed_ip: observedIp,
        ip_verified_at: now,
        last_heartbeat_at: now,
        agent_version: nextAgentVersion,
        updated_at: now,
      });
      this._audit({
        actorType: 'station',
        actorId: current.id,
        action: 'station.heartbeat_verified',
        targetType: 'station',
        targetId: current.id,
        result: 'active',
        details: { stationId: current.id, service: current.service },
      });
      const assigned = this._promoteService(current.service, now);
      return {
        status: 200,
        body: {
          verified: true,
          station: this._stationView(this.store.getStationById(current.id), now),
          assignedLeases: assigned.length,
        },
      };
    });
  }

  // ---------------------------------------------------------- queue / tickets

  requestLease(memberId, { service, purpose, idempotencyKey }) {
    return this._tx(() => {
      const now = this.now();
      const member = this.store.getMemberById(memberId);
      if (!member) throw new HttpError(401, 'unauthorized', 'Member not found.');
      if (!member.enabled) throw new HttpError(403, 'member_disabled', 'Member is disabled.');

      // Idempotency key wins over every other rule: always return the same ticket.
      const existing = this.store.getTicketByIdempotency(memberId, idempotencyKey);
      if (existing) {
        if (existing.state === 'waiting') {
          return { status: 202, body: this._waitingPayload(existing, { replayed: true }) };
        }
        if (existing.state === 'assigned' && this.store.getActiveLeaseByTicket(existing.id)) {
          return { status: 200, body: { ...this._ticketPayload(existing, true), replayed: true } };
        }
        return { status: 200, body: { ...this._ticketPayload(existing, false), replayed: true } };
      }

      const active = this.store.getActiveLeaseByMember(memberId);
      if (active) {
        throw new HttpError(409, 'member_has_active_lease', 'Member already holds an active lease; release it before requesting another.', {
          leaseId: active.id,
        });
      }

      // One waiting ticket per member per service: a different idempotency key
      // for the same service reuses the existing waiting ticket.
      const waitingSame = this.store.getWaitingTicketByMemberService(memberId, service);
      if (waitingSame) {
        return { status: 202, body: this._waitingPayload(waitingSame, { reused: true }) };
      }

      const station = this.store.findEligibleStation(service, now - this.ipFreshMs);
      const ticketId = newId('tkt');

      if (station) {
        this.store.insertTicket({
          id: ticketId,
          memberId,
          service,
          purpose,
          idempotencyKey,
          state: 'assigned',
          enqueuedAt: now,
          updatedAt: now,
        });
        const ticket = this.store.getTicketById(ticketId);
        const { leaseRow, plainToken } = this._createLeaseForTicket(ticket, station, now, {
          deliverNow: true,
          actorType: 'member',
          actorId: memberId,
        });
        return {
          status: 201,
          body: {
            ticketId,
            lease: this._leaseView(leaseRow),
            leaseToken: plainToken,
            station: publicStationRef(station),
          },
        };
      }

      this.store.insertTicket({
        id: ticketId,
        memberId,
        service,
        purpose,
        idempotencyKey,
        state: 'waiting',
        enqueuedAt: now,
        updatedAt: now,
      });
      const ticket = this.store.getTicketById(ticketId);
      this._audit({
        actorType: 'member',
        actorId: memberId,
        action: 'ticket.queued',
        targetType: 'ticket',
        targetId: ticketId,
        result: 'waiting',
        details: { ticketId, service, memberId },
      });
      return { status: 202, body: this._waitingPayload(ticket) };
    });
  }

  getTicketForMember(memberId, ticketId) {
    return this._tx(() => {
      const ticket = this.store.getTicketById(ticketId);
      if (!ticket) throw notFound('ticket_not_found', 'Ticket not found.');
      if (ticket.member_id !== memberId) throw forbidden('ticket_not_owned', 'This ticket belongs to another member.');
      return this._ticketPayload(ticket, true);
    });
  }

  getMemberOverview(memberId) {
    return this._tx(() => {
      const now = this.now();
      const lease = this.store.getActiveLeaseByMember(memberId);
      const station = lease ? this.store.getStationById(lease.station_id) : null;
      const waitingTickets = this.store.listWaitingTicketsByMember(memberId).map((ticket) => ({
        ticketId: ticket.id,
        service: ticket.service,
        purpose: ticket.purpose,
        position: this.store.getWaitingPosition(ticket.service, ticket.seq),
        enqueuedAt: iso(ticket.enqueued_at),
      }));
      return {
        lease: lease ? { ...this._leaseView(lease), station: publicStationRef(station) } : null,
        waitingTickets,
        serverTime: iso(now),
      };
    });
  }

  renewLease(memberId, leaseId) {
    return this._tx(() => {
      const now = this.now();
      let lease = this.store.getLeaseById(leaseId);
      if (!lease) throw notFound('lease_not_found', 'Lease not found.');
      if (lease.member_id !== memberId) throw forbidden('lease_not_owned', 'This lease belongs to another member.');
      if (lease.state !== 'active') {
        throw new HttpError(409, 'lease_not_active', 'Lease is not active.', { state: lease.state });
      }
      if (now >= lease.expires_at) {
        // Defensive: the HTTP layer sweeps first, but keep renew fail-closed if called directly.
        this._expireLease(lease, now);
        const station = this.store.getStationById(lease.station_id);
        if (station) this._promoteService(station.service, now);
        lease = this.store.getLeaseById(lease.id);
        return {
          status: 409,
          body: { error: 'lease_not_active', message: 'Lease has expired.', lease: this._leaseView(lease) },
        };
      }
      const cap = lease.created_at + this.leaseMaxTtlMs;
      const nextExpiresAt = Math.min(lease.expires_at + this.leaseTtlMs, cap);
      const extended = nextExpiresAt > lease.expires_at;
      this.store.updateLease(lease.id, { expires_at: nextExpiresAt, last_renewed_at: now });
      this._audit({
        actorType: 'member',
        actorId: memberId,
        action: 'lease.renewed',
        targetType: 'lease',
        targetId: lease.id,
        result: 'active',
        details: { leaseId: lease.id, expiresAt: iso(nextExpiresAt), extended, atMaxTtl: nextExpiresAt === cap },
      });
      return {
        status: 200,
        body: {
          lease: this._leaseView(this.store.getLeaseById(lease.id)),
          extended,
          atMaxTtl: nextExpiresAt === cap,
        },
      };
    });
  }

  releaseLease(memberId, leaseId) {
    return this._tx(() => {
      const now = this.now();
      const lease = this.store.getLeaseById(leaseId);
      if (!lease) throw notFound('lease_not_found', 'Lease not found.');
      if (lease.member_id !== memberId) throw forbidden('lease_not_owned', 'This lease belongs to another member.');
      if (lease.state === 'released') {
        return {
          status: 200,
          body: { released: true, alreadyReleased: true, lease: this._leaseView(lease) },
        };
      }
      if (lease.state !== 'active') {
        throw new HttpError(409, 'lease_not_active', 'Lease is not active.', { state: lease.state });
      }
      if (now >= lease.expires_at) {
        this._expireLease(lease, now);
        const station = this.store.getStationById(lease.station_id);
        if (station) this._promoteService(station.service, now);
        return {
          status: 409,
          body: {
            error: 'lease_not_active',
            message: 'Lease has expired.',
            lease: this._leaseView(this.store.getLeaseById(lease.id)),
          },
        };
      }
      this.store.updateLease(lease.id, {
        state: 'released',
        ended_at: now,
        end_reason: 'released',
        token_enc: null,
        token_iv: null,
        token_tag: null,
      });
      this.store.updateTicketState(lease.ticket_id, 'expired', now);
      this._audit({
        actorType: 'member',
        actorId: memberId,
        action: 'lease.released',
        targetType: 'lease',
        targetId: lease.id,
        result: 'released',
        details: { leaseId: lease.id, ticketId: lease.ticket_id, stationId: lease.station_id, memberId },
      });
      const station = this.store.getStationById(lease.station_id);
      const assigned = station ? this._promoteService(station.service, now) : [];
      return {
        status: 200,
        body: {
          released: true,
          lease: this._leaseView(this.store.getLeaseById(lease.id)),
          assignedLeases: assigned.length,
        },
      };
    });
  }

  // ------------------------------------------------------------------- admin

  forceReleaseLease(leaseId) {
    return this._tx(() => {
      const now = this.now();
      const lease = this.store.getLeaseById(leaseId);
      if (!lease) throw notFound('lease_not_found', 'Lease not found.');
      if (lease.state !== 'active') {
        throw new HttpError(409, 'lease_not_active', 'Lease is not active.', { state: lease.state });
      }
      this._revokeLease(lease, now, {
        reason: 'admin_force_release',
        actorType: 'admin',
        actorId: 'admin',
        action: 'lease.force_released',
        result: 'revoked',
      });
      const station = this.store.getStationById(lease.station_id);
      const assigned = station ? this._promoteService(station.service, now) : [];
      return {
        status: 200,
        body: {
          released: true,
          lease: this._leaseView(this.store.getLeaseById(lease.id)),
          assignedLeases: assigned.length,
        },
      };
    });
  }

  getQueueAdmin() {
    return {
      generatedAt: iso(this.now()),
      queue: this.store.listQueueEntries().map((row) => ({
        ticketId: row.id,
        service: row.service,
        position: Number(row.position),
        memberId: row.member_id,
        memberName: row.member_name,
        purpose: row.purpose,
        enqueuedAt: iso(row.enqueued_at),
      })),
    };
  }

  getLeasesAdmin(state = null) {
    return {
      generatedAt: iso(this.now()),
      leases: this.store.listLeases(state).map((row) => ({
        ...this._leaseView(row),
        memberName: row.member_name,
        stationLabel: row.station_label,
        service: row.station_service,
      })),
    };
  }

  getAuditAdmin(limit = 100) {
    return {
      entries: this.store.listAudit(limit).map((row) => {
        let details = null;
        if (row.details !== null) {
          try {
            details = JSON.parse(row.details);
          } catch {
            details = null;
          }
        }
        return {
          id: Number(row.id),
          at: iso(row.at),
          actor: { type: row.actor_type, id: row.actor_id },
          action: row.action,
          target: row.target_type || row.target_id ? { type: row.target_type, id: row.target_id } : null,
          result: row.result,
          details,
        };
      }),
    };
  }

  // ------------------------------------------------------ station views / status

  /**
   * Minimal metadata for a station runner: who currently owns the browser or
   * "state: free". Never returns accountSecret, proxyUrl, IP addresses, tokens
   * or hashes. The runner is expected to read its local credential source.
   */
  getStationSession(stationId) {
    return this._tx(() => {
      const now = this.now();
      const station = this.store.getStationById(stationId);
      if (!station) throw notFound('station_not_found', 'Station not found.');
      const lease = this.store.getActiveLeaseByStation(station.id);
      const stationInfo = {
        id: station.id,
        label: station.label,
        service: station.service,
        status: station.status,
        assignable: this._isFresh(station, now) && !lease,
      };
      if (!lease) {
        return { state: 'free', station: stationInfo, lease: null, serverTime: iso(now) };
      }
      const member = this.store.getMemberById(lease.member_id);
      return {
        state: 'in_use',
        station: stationInfo,
        lease: {
          id: lease.id,
          memberId: lease.member_id,
          memberName: member?.name ?? null,
          purpose: lease.purpose,
          createdAt: iso(lease.created_at),
          expiresAt: iso(lease.expires_at),
          lastRenewedAt: iso(lease.last_renewed_at),
        },
        serverTime: iso(now),
      };
    });
  }

  /**
   * Public dashboard feed. Deliberately minimal: service -> queueLength +
   * stations [{id,label,state}]. No IPs, account labels, member data or secrets.
   *
   * State mapping:
   *   blocked  station status blocked (IP mismatch / admin block)
   *   offline  disabled, or active with stale/unverified IP heartbeat
   *   waiting  newly created / reset station that has not yet verified
   *   in_use   active, freshly verified, has an active lease
   *   queued   active, freshly verified, free, but waiting tickets exist
   *            (e.g. every waiting member already holds another active lease)
   *   free     active, freshly verified, free, and no waiting tickets
   */
  getPublicStatus() {
    const now = this.now();
    const services = {};
    const activeLeases = this.store.listActiveLeases();
    const leaseByStation = new Map(activeLeases.map((lease) => [lease.station_id, lease]));
    const waitingCounts = new Map(this.store.listWaitingCounts().map((row) => [row.service, row.c]));

    for (const station of this.store.listStations()) {
      const service = station.service;
      if (!services[service]) {
        services[service] = { queueLength: waitingCounts.get(service) ?? 0, stations: [] };
      }
      let state;
      if (station.status === 'blocked') state = 'blocked';
      else if (station.status === 'disabled') state = 'offline';
      else if (station.status === 'unconfigured') state = 'waiting';
      else if (!this._isFresh(station, now)) state = 'offline';
      else if (leaseByStation.has(station.id)) state = 'in_use';
      else if ((waitingCounts.get(service) ?? 0) > 0) state = 'queued';
      else state = 'free';
      services[service].stations.push({ id: station.id, label: station.label, state });
    }

    // A service can have a queue even before its first station is registered.
    for (const [service, count] of waitingCounts) {
      if (!services[service]) services[service] = { queueLength: count, stations: [] };
    }

    const sortedServices = {};
    for (const service of Object.keys(services).sort()) sortedServices[service] = services[service];
    return { generatedAt: iso(now), services: sortedServices };
  }
}
