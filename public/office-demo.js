const departments = [{ id: 'product', name: '产品运营' }, { id: 'engineering', name: '研发组' }];
const chair = 'demo-chen';
const operator = 'demo-an';
const reviewer = 'demo-ning';
const rounds = [
  [chair, 'opening', '今天确认发布前的检查结果、回滚安排和上线决策。请分别汇报。'],
  [operator, 'report', '核心流程已通过回归，待复核灰度日志和回滚演练。'],
  [reviewer, 'report', '告警阈值已经配置，值班表还有一处需要确认。'],
  [operator, 'discussion', '建议先灰度发布。若告警触发，我负责暂停并记录现场。'],
  [reviewer, 'discussion', '同意先灰度。我会在上线前补齐值班表，再和许安一起复核回滚清单。'],
  [chair, 'minutes', '决定先做灰度发布。许安负责灰度复核，江宁负责值班表和回滚清单。两项确认完成后再扩大范围。'],
];

export function officeDemoSnapshot(elapsed) {
  const active = Math.floor(elapsed / 7000);
  const members = [
    [chair, '林晨 · 演示经理', 'manager', 'product'],
    [operator, '许安 · 演示员工', 'employee', 'product'],
    [reviewer, '江宁 · 演示员工', 'employee', 'product'],
    ['demo-fang', '方乔 · 演示研发', 'employee', 'engineering'],
  ].map(([id, name, role, departmentId]) => {
    const speaking = rounds[active]?.[0] === id;
    return { id, name, role, departmentId, effectiveDepartmentId: departmentId,
      status: speaking ? 'busy' : 'ready', available: !speaking, enabled: true };
  });
  return { departments, members, jobs: [], transfers: [], messages: [], events: [],
    meetings: [{
      id: 'demo-meeting', departmentId: 'product', chairId: chair, title: '演示 · 产品发布例会',
      agenda: '确认发布检查、灰度安排和回滚责任。每一轮发言都会出现在下方的会议记录里。',
      state: active < rounds.length ? 'active' : 'finished',
      turns: rounds.map(([memberId, phase, text], index) => ({
        memberId, phase, jobId: index <= active ? 'demo-turn-' + index : null,
        state: index < active ? 'succeeded' : index === active ? 'running' : 'waiting',
        text: index <= active ? text : '',
      })),
    }] };
}
