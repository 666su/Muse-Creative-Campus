// Shared organization-view helpers extracted from cloud-office.js so the owner
// cloud office and the campus preview render the same org cards, department
// rows, stats and role labels without maintaining two copies.
export const orgEscape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

export function orgStatsText(stats, { pool = false } = {}) {
  if (pool) return `${stats.people} 位待聘 Muse`;
  return `${stats.people} 人 · 在线 ${stats.online}${stats.connector ? ` · 云端连接 ${stats.connector}` : ''} · 忙碌 ${stats.busy} · 未完结任务 ${stats.openJobs}${stats.activeMeetings ? ` · 会议 ${stats.activeMeetings}` : ''}`;
}

export function aggregateOrgStats(list) {
  const stats = { people: 0, online: 0, busy: 0, connector: 0, openJobs: 0, activeMeetings: 0 };
  for (const item of list) {
    for (const key of Object.keys(stats)) stats[key] += Number(item?.[key]) || 0;
  }
  return stats;
}

export function orgCompanyName(model, department) {
  const company = model.companies.find(c => c.id === department.companyId);
  return company ? company.name : '集团直属';
}

export function orgPersonName(person) {
  return person?.displayName ?? person?.name ?? '';
}

export function orgDepartmentHeads(model, department) {
  if (Array.isArray(department.heads)) return department.heads;
  if (department.head) return [department.head];
  return (model.members || []).filter(member =>
    member.enabled !== false && member.role === 'manager' && member.departmentId === department.id);
}

export function orgMemberRoleLabel(member, { departmentId = null, companyManagerId = null, lang = 'zh-CN' } = {}) {
  const isCompanyManager = member.isCompanyManager
    ?? (companyManagerId != null && member.id === companyManagerId);
  const isDepartmentHead = member.isDepartmentHead
    ?? (member.role === 'manager' && (departmentId == null || member.departmentId === departmentId));
  const parts = [];
  const english = String(lang ?? '').toLowerCase().startsWith('en');
  if (isCompanyManager) parts.push(english ? 'Company Manager' : '公司经理');
  if (isDepartmentHead) parts.push(english ? 'Department Head' : '部门负责人');
  if (!parts.length) parts.push(english
    ? (member.role === 'manager' ? 'Manager' : 'Employee')
    : (member.role === 'manager' ? '经理' : '员工'));
  return parts.join(' / ');
}

export function orgDeptRowMarkup({
  department,
  companyName,
  stats,
  canManage = false,
  companies = [],
  headName = '',
  esc = orgEscape,
}) {
  const options = ['<option value="">集团直属（不归属子公司）</option>', ...companies.map(c =>
    `<option value="${esc(c.id)}"${c.id === department.companyId ? ' selected' : ''}>${esc(c.name)}</option>`)].join('');
  const owner = canManage
    ? `<span class="org-owner" data-org-owner="${esc(department.id)}"><select data-org-company-select aria-label="调整 ${esc(department.name)} 的归属公司">${options}</select><button type="button" data-org-save-owner>保存归属</button></span>`
    : '';
  const head = headName
    ? `<small class="org-head-name">部门负责人：${esc(headName)}</small>`
    : '<small class="org-head-name org-head-missing">部门负责人：未指定</small>';
  return `<div class="org-dept"><button type="button" class="org-link" data-org-open-department="${esc(department.id)}">${esc(department.name)}</button><small>${stats.people} 人 · 在线 ${stats.online} · ${esc(companyName)}</small>${head}${owner}</div>`;
}

export function orgPersonRowMarkup({
  member,
  roleLabel,
  statusLabel,
  enabledLabel,
  homeNote = '',
  actionLabel = '',
  actionAttribute = '',
  esc = orgEscape,
}) {
  const action = actionLabel && actionAttribute
    ? `<button type="button" ${actionAttribute}>${esc(actionLabel)}</button>`
    : '';
  return `<div class="entry org-person"><strong>${esc(orgPersonName(member))}</strong><small>${esc(roleLabel)} · ${esc(statusLabel)} · ${esc(enabledLabel)}${homeNote ? ` · ${esc(homeNote)}` : ''}</small>${action}</div>`;
}
