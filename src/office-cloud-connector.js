// The Muse account calls these tools from its own environment. The connector
// only sees the task assigned to the authenticated MCC member.
// Cloud connector tasks run inside a Muse agent turn and cannot renew the
// lease in the background. The scheduler renews them automatically while the
// assigned member remains employed, so long provider work never expires on a
// wall-clock timer.
export const CONNECTOR_LEASE_MS = 30 * 60 * 1000;
const instanceId = actor => 'mcc-muse-connector:' + actor;

export function isCloudConnectorInstance(memberId, device) {
  return device === instanceId(memberId);
}

export function claimConnectorTask(office, actor) {
  return office.tx(() => {
    const member = office.member(actor);
    if ((member.provider_id ?? 'muse') !== 'muse') {
      throw Object.assign(new Error('Muse Connector only supports Muse member accounts'), { status: 403 });
    }
    const device = instanceId(actor);
    const heartbeat = office.heartbeat(actor, { instanceId: device, presence: 'ready' });
    if (heartbeat.activeJobId) {
      return { state: heartbeat.state, activeJobId: heartbeat.activeJobId, job: null };
    }

    const { job } = office.claim(actor, { instanceId: device });
    if (!job) return { state: 'idle', job: null };
    const { leaseUntil } = office.transition(actor, job.id, {
      instanceId: device, leaseId: job.leaseId, leaseVersion: job.leaseVersion,
    }, 'start', { leaseMs: CONNECTOR_LEASE_MS });
    const work = { ...job, leaseUntil };
    if (job.mode === 'manager_plan') {
      const { department, members, directory, borrowable } = office.managerSnapshot(actor);
      work.planning = {
        department, members, directory, borrowable,
        expectedResult: {
          tasks: [{ title: 'Task title', prompt: 'Task scope', priority: 0, targetMemberId: null }],
          transfers: [{ memberId: 'Employee ID', durationMinutes: 60 }],
          messages: [{ recipientId: 'Manager ID', content: 'Coordination message' }],
          decisions: [{ transferId: 'Transfer ID', decision: 'approve' }],
          meetings: [{ title: 'Meeting title', agenda: 'Agenda', participantIds: ['Colleague ID'] }],
        },
      };
    }
    return { state: 'running', job: work };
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
