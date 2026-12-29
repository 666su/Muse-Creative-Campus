// The Muse account calls these tools from its own environment. The connector
// only sees the task assigned to the authenticated MCC member.
// Cloud connector tasks run inside a Muse agent turn and cannot renew the
// lease in the background. The scheduler renews them automatically while the
// assigned member remains employed, so long provider work never expires on a
// wall-clock timer.
export const CONNECTOR_LEASE_MS = 30 * 60 * 1000;
const instanceId = actor => 'mcc-muse-connector:' + actor;
const messagingHint = {
  available: true,
  pullOnly: true,
  read: 'GET /api/office/worker/connector/messages',
  send: 'POST /api/office/worker/connector/messages',
  markRead: 'POST /api/office/worker/connector/messages/{id}/read',
  note: 'Messages are stored in the office inbox and are not pushed into a running task or cloud conversation. Use these independent tools while a task is running; they do not claim, complete, or change the current task lease, presence, or heartbeat. A task created with createManagedOfficeTask is a queued task, not an inbox message.',
};

export function isCloudConnectorInstance(memberId, device) {
  return device === instanceId(memberId);
}

function connectorMember(office, actor) {
  const member = office.member(actor);
  if ((member.provider_id ?? 'muse') !== 'muse') {
    throw Object.assign(new Error('Muse Connector only supports Muse member accounts'), { status: 403 });
  }
  return member;
}

function connectorMessaging(office, actor) {
  const unreadCount = office.db.prepare(
    'SELECT COUNT(*) AS n FROM office_manager_messages WHERE recipient_id=? AND read_at IS NULL',
  ).get(actor).n;
  return { ...messagingHint, unreadCount };
}

function withPlanning(office, actor, work) {
  if (work.mode !== 'manager_plan') return work;
  const { department, members, directory, borrowable } = office.managerSnapshot(actor);
  return {
    ...work,
    planning: {
      department, members, directory, borrowable,
      expectedResult: {
        tasks: [{ title: 'Task title', prompt: 'Task scope', priority: 0, targetMemberId: null }],
        transfers: [{ memberId: 'Employee ID', durationMinutes: 60 }],
        messages: [{ recipientId: 'Manager ID', content: 'Coordination message' }],
        decisions: [{ transferId: 'Transfer ID', decision: 'approve' }],
        meetings: [{ title: 'Meeting title', agenda: 'Agenda', participantIds: ['Colleague ID'] }],
      },
    },
  };
}

export function claimConnectorTask(office, actor) {
  return office.tx(() => {
    connectorMember(office, actor);
    const device = instanceId(actor);
    const heartbeat = office.heartbeat(actor, { instanceId: device, presence: 'ready' });
    if (heartbeat.activeJobId) {
      const row = office.activeJob(actor);
      if (row && row.id === heartbeat.activeJobId && isCloudConnectorInstance(actor, row.lease_instance)) {
        return {
          state: heartbeat.state,
          activeJobId: heartbeat.activeJobId,
          job: withPlanning(office, actor, office.activeJobWork(actor)),
          resumed: true,
          messaging: connectorMessaging(office, actor),
        };
      }
      return { state: heartbeat.state, activeJobId: heartbeat.activeJobId, job: null, resumed: false, messaging: connectorMessaging(office, actor) };
    }

    const { job } = office.claim(actor, { instanceId: device });
    if (!job) return { state: 'idle', job: null, messaging: connectorMessaging(office, actor) };
    const { leaseUntil } = office.transition(actor, job.id, {
      instanceId: device, leaseId: job.leaseId, leaseVersion: job.leaseVersion,
    }, 'start', { leaseMs: CONNECTOR_LEASE_MS });
    const work = withPlanning(office, actor, { ...job, leaseUntil });
    return { state: 'running', job: work, messaging: connectorMessaging(office, actor) };
  });
}

export function completeConnectorTask(office, actor, jobId, body) {
  if (typeof body?.result !== 'string' || !body.result.trim()) {
    throw Object.assign(new Error('a non-empty result is required'), { status: 400 });
  }
  return office.transition(actor, jobId, {
    instanceId: instanceId(actor),
    leaseId: body.leaseId,
    leaseVersion: body.leaseVersion,
    result: body.result,
    state: body.state,
  }, 'complete', { connectorReceipt: true });
}

// Independent pull-based message actions for Muse tool callers. They work
// whether or not the caller currently holds a running task lease, and they
// never call heartbeat/claim/transition or update office_members/office_jobs.
export function listConnectorMessages(office, actor, query = {}) {
  connectorMember(office, actor);
  return office.listMessages(actor, query);
}

export function sendConnectorMessage(office, actor, body = {}) {
  connectorMember(office, actor);
  return office.sendMemberMessage(actor, body);
}

export function markConnectorMessageRead(office, actor, messageId) {
  connectorMember(office, actor);
  return office.markMessageRead(actor, messageId);
}
