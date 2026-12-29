import { randomUUID } from 'node:crypto';

/**
 * Minimal `/api/campus/org/*` bridge for the root control-plane server.
 *
 * The root server owns the single authoritative OfficeScheduler and the
 * legacy `/api/office/*` + `/api/office/worker/*` routes. Mounting the new
 * campus organization projection/write routes on that same scheduler makes
 * old worker URLs and the new 3D campus UI share one permission/task source.
 *
 * Authorization is resolved by src/server.js:
 *   - ctx.owner === true for the configured owner token (MCC_TOKEN)
 *   - ctx.actor is the member ID for a Worker Token
 * All routes require authorization (owner token or Worker Token) on the root
 * server; the trusted loopback desktop host performs proxy-side auth so the
 * owner token is never exposed to the renderer or an unauthenticated browser.
 */
export function createOfficeOrgRoutes(adapter) {
  const requireOwner = (ctx) => {
    if (!ctx.owner) {
      const error = new Error('admin token required');
      error.status = 403;
      throw error;
    }
  };
  const requireWorker = (ctx) => {
    if (ctx.owner || !ctx.actor) {
      const error = new Error('worker unauthorized');
      error.status = 401;
      throw error;
    }
  };
  const requireActor = (ctx) => {
    if (!ctx.actor) {
      const error = new Error('unauthorized');
      error.status = 401;
      throw error;
    }
  };
  const requestId = (ctx) => {
    const headerKey = ctx.req?.headers?.['idempotency-key'];
    return ctx.body?.requestId
      || (typeof headerKey === 'string' && headerKey.trim())
      || randomUUID();
  };

  return {
    // ---- public organization projection --------------------------------
    'GET /api/campus/org/overview': () => adapter.overview(),
    'GET /api/campus/org/departments/:id/members': ctx => adapter.members({
      scope: 'department', id: ctx.params.id, cursor: ctx.query.cursor, limit: ctx.query.limit,
    }),
    'GET /api/campus/org/companies/:id/members': ctx => adapter.members({
      scope: 'company', id: ctx.params.id, cursor: ctx.query.cursor, limit: ctx.query.limit,
    }),
    'GET /api/campus/org/direct/members': ctx => adapter.members({
      scope: 'direct', cursor: ctx.query.cursor, limit: ctx.query.limit,
    }),
    'GET /api/campus/org/talent-pool/members': ctx => adapter.members({
      scope: 'talent_pool', cursor: ctx.query.cursor, limit: ctx.query.limit,
    }),
    'GET /api/campus/org/offices/:officeKey': (ctx) => {
      const office = adapter.officeByKey(ctx.params.officeKey);
      if (!office) {
        const error = new Error('Office not found');
        error.status = 404;
        throw error;
      }
      return office;
    },
    'GET /api/campus/org/meeting-rooms': () => ({ rooms: adapter.meetingRooms() }),

    // ---- owner-only organization writes --------------------------------
    'POST /api/campus/org/companies': (ctx) => { requireOwner(ctx); return adapter.addCompany(ctx.body); },
    'POST /api/campus/org/companies/:id/manager': (ctx) => {
      requireOwner(ctx);
      return adapter.setCompanyManager(ctx.params.id, ctx.body.memberId);
    },
    'DELETE /api/campus/org/companies/:id/manager': (ctx) => {
      requireOwner(ctx);
      return adapter.clearCompanyManager(ctx.params.id);
    },
    'POST /api/campus/org/departments': (ctx) => { requireOwner(ctx); return adapter.addDepartment(ctx.body); },
    'PATCH /api/campus/org/departments/:id': (ctx) => {
      requireOwner(ctx);
      return adapter.setDepartmentCompany(ctx.params.id, ctx.body);
    },
    'POST /api/campus/org/talent-pool/members': (ctx) => {
      requireOwner(ctx);
      return adapter.registerTalent(ctx.body);
    },
    'POST /api/campus/org/members': (ctx) => { requireOwner(ctx); return adapter.addMember(ctx.body); },

    // ---- authenticated member/manager writes ---------------------------
    'GET /api/campus/org/offices/:officeKey/account-binding': (ctx) => {
      requireActor(ctx);
      return adapter.accountBinding(ctx.actor, ctx.params.officeKey);
    },
    'POST /api/campus/org/talent-pool/members/:id/hire': (ctx) => {
      requireActor(ctx);
      return adapter.hire(ctx.actor, ctx.params.id, ctx.body.departmentId);
    },
    'POST /api/campus/org/members/:id/hire': (ctx) => {
      requireActor(ctx);
      return adapter.hire(ctx.actor, ctx.params.id, ctx.body.departmentId);
    },
    'POST /api/campus/org/members/:id/return': (ctx) => {
      requireActor(ctx);
      const result = adapter.returnToPool(ctx.actor, ctx.params.id);
      return { ok: true, memberId: result.id, inTalentPool: result.inTalentPool };
    },
    'POST /api/campus/org/jobs': (ctx) => {
      requireActor(ctx);
      const result = adapter.submit(ctx.actor, { ...ctx.body, requestId: requestId(ctx) });
      return { id: result.id, state: result.state, repeated: Boolean(result.repeated) };
    },
    'GET /api/campus/org/operator': (ctx) => {
      requireActor(ctx);
      return adapter.operator(ctx.actor);
    },
    'GET /api/campus/org/tasks/summary': (ctx) => {
      requireActor(ctx);
      return adapter.taskSummary(ctx.actor, {
        officeKey: ctx.query.officeKey,
        memberId: ctx.query.memberId,
        limit: ctx.query.limit,
      });
    },

    // ---- member chat bridge --------------------------------------------
    'GET /api/campus/org/chat/status': (ctx) => {
      requireActor(ctx);
      return adapter.chatStatus(ctx.actor, {
        officeKey: ctx.query.officeKey,
        memberId: ctx.query.memberId,
      });
    },
    'POST /api/campus/org/chat/requests': (ctx) => {
      requireActor(ctx);
      return adapter.chatCreate(ctx.actor, { ...ctx.body, requestId: requestId(ctx) });
    },
    'GET /api/campus/org/chat/requests/:id': (ctx) => {
      requireActor(ctx);
      return adapter.chatGet(ctx.actor, ctx.params.id);
    },
    'POST /api/campus/org/chat/bridge/presence': (ctx) => {
      requireWorker(ctx);
      return adapter.chatBridgePresence(ctx.actor, ctx.body);
    },
    'POST /api/campus/org/chat/bridge/claim': (ctx) => {
      requireWorker(ctx);
      return adapter.chatBridgeClaim(ctx.actor, ctx.body);
    },
    'POST /api/campus/org/chat/bridge/complete/:id': (ctx) => {
      requireWorker(ctx);
      return adapter.chatBridgeComplete(ctx.actor, ctx.params.id, ctx.body);
    },
    'POST /api/campus/org/chat/open': (ctx) => {
      requireActor(ctx);
      return adapter.chatOpenCreate(ctx.actor, { ...ctx.body, requestId: requestId(ctx) });
    },
    'GET /api/campus/org/chat/open/:id': (ctx) => {
      requireActor(ctx);
      return adapter.chatOpenGet(ctx.actor, ctx.params.id);
    },
    'POST /api/campus/org/chat/bridge/open/claim': (ctx) => {
      requireWorker(ctx);
      return adapter.chatOpenBridgeClaim(ctx.actor, ctx.body);
    },
    'POST /api/campus/org/chat/bridge/open/complete/:id': (ctx) => {
      requireWorker(ctx);
      return adapter.chatOpenBridgeComplete(ctx.actor, ctx.params.id, ctx.body);
    },

    // ---- shared meetings ------------------------------------------------
    'GET /api/campus/org/meetings': (ctx) => {
      requireActor(ctx);
      return { meetings: adapter.meetingsFor(ctx.actor) };
    },
    'POST /api/campus/org/meetings': (ctx) => {
      requireActor(ctx);
      return adapter.createMeeting(ctx.actor, { ...ctx.body, requestId: requestId(ctx) });
    },
    'GET /api/campus/org/meetings/:id': (ctx) => {
      requireActor(ctx);
      const meeting = adapter.meetingFor(ctx.actor, ctx.params.id);
      if (!meeting) {
        const error = new Error('Meeting not found');
        error.status = 404;
        throw error;
      }
      return { meeting };
    },
    'POST /api/campus/org/meetings/:id/cancel': (ctx) => {
      requireActor(ctx);
      return adapter.cancelMeeting(ctx.actor, ctx.params.id);
    },
  };
}
