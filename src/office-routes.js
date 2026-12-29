import {
  claimConnectorTask, completeConnectorTask,
  listConnectorMessages, markConnectorMessageRead, sendConnectorMessage,
} from './office-cloud-connector.js';

/**
 * Shared HTTP route table for the office scheduler. The root server mounts
 * every route; the campus backend mounts only `/api/office/worker/*` and adds
 * its own minimal organization projection/write adapter.
 */
export function createOfficeRoutes(office) {
  return {
    'GET /api/office/snapshot': () => office.snapshot(),
    'GET /api/office/companies': () => office.companies(),
    'POST /api/office/companies': ctx => office.addCompany(ctx.body),
    'POST /api/office/companies/:id/manager': ctx => office.setCompanyManager(ctx.params.id, ctx.body.memberId),
    'DELETE /api/office/companies/:id/manager': ctx => office.clearCompanyManager(ctx.params.id),
    'POST /api/office/departments': ctx => office.addDepartment(ctx.body),
    'PATCH /api/office/departments/:id': ctx => office.setDepartmentCompany(ctx.params.id, ctx.body),
    'POST /api/office/departments/:id/company': ctx => office.setDepartmentCompany(ctx.params.id, ctx.body),
    'POST /api/office/members': ctx => office.addMember(ctx.body),
    'POST /api/office/talent-pool/members': ctx => office.registerTalentMember(ctx.body),
    'POST /api/office/talent-pool/members/:id/hire': ctx => office.hireMember('owner', ctx.params.id, ctx.body.departmentId),
    'POST /api/office/members/:id/hire': ctx => office.hireMember('owner', ctx.params.id, ctx.body.departmentId),
    'POST /api/office/members/:id/return': ctx => office.returnMemberToTalentPool('owner', ctx.params.id),
    'POST /api/office/members/:id/token': ctx => office.rotateToken(ctx.params.id),
    'POST /api/office/members/:id/enabled': ctx => office.setMemberEnabled(ctx.params.id, ctx.body.enabled),
    'POST /api/office/jobs': ctx => office.submit('owner', ctx.body),
    'POST /api/office/jobs/:id/cancel': ctx => office.cancelQueued('owner', ctx.params.id),
    'POST /api/office/jobs/:id/reconcile': ctx => office.resolveUncertain(ctx.params.id, ctx.body),
    'POST /api/office/meetings': ctx => office.createMeeting('owner', ctx.body),
    'POST /api/office/meetings/:id/cancel': ctx => office.cancelMeeting('owner', ctx.params.id),
    'POST /api/office/transfers': ctx => office.requestTransfer('owner', ctx.body),
    'POST /api/office/transfers/:id/decision': ctx => office.decideTransfer('owner', ctx.params.id, ctx.body),
    'GET /api/office/worker/self': ctx => office.workerSelf(ctx.actor),
    'POST /api/office/worker/connector/claim': ctx => claimConnectorTask(office, ctx.actor),
    'POST /api/office/worker/connector/jobs/:id/complete': ctx => completeConnectorTask(office, ctx.actor, ctx.params.id, ctx.body),
    'GET /api/office/worker/connector/messages': ctx => listConnectorMessages(office, ctx.actor, ctx.query),
    'POST /api/office/worker/connector/messages': ctx => sendConnectorMessage(office, ctx.actor, ctx.body),
    'POST /api/office/worker/connector/messages/:id/read': ctx => markConnectorMessageRead(office, ctx.actor, ctx.params.id),
    'POST /api/office/worker/heartbeat': ctx => office.heartbeat(ctx.actor, ctx.body),
    'POST /api/office/worker/claim': ctx => office.claim(ctx.actor, ctx.body),
    'POST /api/office/worker/jobs/:id/start': ctx => office.transition(ctx.actor, ctx.params.id, ctx.body, 'start'),
    'POST /api/office/worker/jobs/:id/renew': ctx => office.transition(ctx.actor, ctx.params.id, ctx.body, 'renew'),
    'POST /api/office/worker/jobs/:id/uncertain': ctx => office.transition(ctx.actor, ctx.params.id, ctx.body, 'uncertain'),
    'POST /api/office/worker/jobs/:id/progress': ctx => office.transition(ctx.actor, ctx.params.id, ctx.body, 'progress'),
    'POST /api/office/worker/jobs/:id/complete': ctx => office.transition(ctx.actor, ctx.params.id, ctx.body, 'complete'),
    'GET /api/office/worker/manager': ctx => office.managerSnapshot(ctx.actor),
    'POST /api/office/worker/manager/jobs': ctx => office.submit(ctx.actor, ctx.body),
    'POST /api/office/worker/manager/jobs/:id/cancel': ctx => office.cancelQueued(ctx.actor, ctx.params.id),
    'POST /api/office/worker/manager/members/:id/dismiss': ctx => office.dismissMember(ctx.actor, ctx.params.id),
    'POST /api/office/worker/manager/transfers': ctx => office.requestTransfer(ctx.actor, ctx.body),
    'POST /api/office/worker/manager/transfers/:id/decision': ctx => office.decideTransfer(ctx.actor, ctx.params.id, ctx.body),
    'POST /api/office/worker/manager/messages': ctx => office.sendManagerMessage(ctx.actor, ctx.body),
    'GET /api/office/worker/messages': ctx => office.listMessages(ctx.actor, ctx.query),
    'POST /api/office/worker/messages': ctx => office.sendMemberMessage(ctx.actor, ctx.body),
    'POST /api/office/worker/messages/:id/read': ctx => office.markMessageRead(ctx.actor, ctx.params.id),
    'POST /api/office/worker/manager/hire': ctx => office.hireMember(ctx.actor, ctx.body.memberId, ctx.body.departmentId),
    'POST /api/office/worker/manager/talent-pool/:id/hire': ctx => office.hireMember(ctx.actor, ctx.params.id, ctx.body.departmentId),
  };
}

export function matchOfficeRoute(routes, method, pathname) {
  for (const [key, handler] of Object.entries(routes)) {
    const [routeMethod, routePath] = key.split(' ');
    if (routeMethod !== method) continue;
    const routeParts = routePath.split('/');
    const pathParts = pathname.split('/');
    if (routeParts.length !== pathParts.length) continue;
    const params = {};
    let matched = true;
    for (let i = 0; i < routeParts.length; i += 1) {
      const part = routeParts[i];
      if (part.startsWith(':')) params[part.slice(1)] = decodeURIComponent(pathParts[i]);
      else if (part !== pathParts[i]) { matched = false; break; }
    }
    if (matched) return { handler, params };
  }
  return null;
}
