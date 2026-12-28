/**
 * Pure identity helpers for the stable per-member 3D office entry.
 *
 * Entry URL: /office3d.html?officeKey=muse_<24 hex>
 * API:       GET /api/campus/org/offices/:officeKey
 *
 * The officeKey is derived from the stable internal member id by the office
 * backend. Hiring, transfers and returning to the talent pool keep the same
 * officeKey. This module never reads credentials, cookies, tokens, display
 * names as account keys, or desktop commands.
 */

export const OFFICE_KEY_RE = /^muse_[0-9a-f]{24}$/;
export const OFFICE_ENTRY_FILE = 'office3d.html';
export const OFFICE_QUERY_PARAM = 'officeKey';

export function isValidOfficeKey(value) {
  return typeof value === 'string' && OFFICE_KEY_RE.test(value);
}

export function isOfficeEntryLocation(locationLike, doc = null) {
  if (doc && doc.documentElement && doc.documentElement.dataset
    && doc.documentElement.dataset.officeEntry === 'true') return true;
  try {
    const url = new URL(
      locationLike && typeof locationLike === 'object' && 'href' in locationLike
        ? locationLike.href
        : String(locationLike || ''),
      'http://127.0.0.1',
    );
    return /\/office3d\.html$/i.test(url.pathname);
  } catch {
    return false;
  }
}

export function officeKeyFromLocation(locationLike) {
  try {
    const url = new URL(
      locationLike && typeof locationLike === 'object' && 'href' in locationLike
        ? locationLike.href
        : String(locationLike || ''),
      'http://127.0.0.1',
    );
    const raw = url.searchParams.get(OFFICE_QUERY_PARAM);
    return raw === null ? null : raw.trim();
  } catch {
    return null;
  }
}

export function officeEntryUrl(officeKey) {
  return `/office3d.html?${OFFICE_QUERY_PARAM}=${encodeURIComponent(officeKey)}`;
}

/* --------------------------------------------------------------------------
   Campus <-> studio navigation (strict allowlists, never arbitrary URLs)
   -------------------------------------------------------------------------- */

export const CAMPUS_OVERVIEW_PATH = '/campus-overview.html';
export const OFFICE_RETURN_PARAM = 'return';
export const CAMPUS_PANEL_KEYS = Object.freeze(['summary', 'chat', 'job']);
const CAMPUS_ZONE_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const ACCOUNT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normalizeCampusZoneKey(raw) {
  const value = String(raw ?? '').trim();
  if (!value || value === 'all') return 'all';
  if (value === 'direct' || value === 'talent' || value === 'meeting' || value === 'public') return value;
  if (value.startsWith('company:')) {
    const id = value.slice('company:'.length);
    return CAMPUS_ZONE_ID_RE.test(id) ? `company:${id}` : null;
  }
  if (value.startsWith('department:')) {
    const id = value.slice('department:'.length);
    return CAMPUS_ZONE_ID_RE.test(id) ? `department:${id}` : null;
  }
  if (value.startsWith('dept:')) {
    const id = value.slice('dept:'.length);
    return CAMPUS_ZONE_ID_RE.test(id) ? `department:${id}` : null;
  }
  return null;
}

export function normalizeCampusPanel(raw) {
  const value = String(raw ?? '').trim();
  return CAMPUS_PANEL_KEYS.includes(value) ? value : null;
}

/** Build a same-origin, fixed-path campus URL carrying only validated params. */
export function buildCampusReturnUrl({ zone = 'all', memberKey = null, panel = null } = {}) {
  const params = new URLSearchParams();
  const normalizedZone = normalizeCampusZoneKey(zone);
  if (normalizedZone && normalizedZone !== 'all') params.set('zone', normalizedZone);
  if (isValidOfficeKey(memberKey)) params.set('member', memberKey);
  const normalizedPanel = normalizeCampusPanel(panel);
  if (normalizedPanel && normalizedPanel !== 'summary') params.set('panel', normalizedPanel);
  const query = params.toString();
  return CAMPUS_OVERVIEW_PATH + (query ? `?${query}` : '');
}

export function officeZoneKey(office) {
  if (!office || typeof office !== 'object') return 'all';
  if (office.inTalentPool === true) return 'talent';
  const affiliation = office.affiliation && typeof office.affiliation === 'object' ? office.affiliation : {};
  if (affiliation.type === 'talent_pool') return 'talent';
  const deptCandidates = [office.effectiveDepartmentId, office.departmentId, affiliation.departmentId];
  for (const candidate of deptCandidates) {
    if (typeof candidate !== 'string' || !candidate) continue;
    const zone = normalizeCampusZoneKey(`department:${candidate}`);
    if (zone) return zone;
  }
  const companyCandidates = [office.companyId, affiliation.companyId];
  for (const candidate of companyCandidates) {
    if (typeof candidate !== 'string' || !candidate) continue;
    const zone = normalizeCampusZoneKey(`company:${candidate}`);
    if (zone) return zone;
  }
  return 'all';
}

/** Direct studio link with a validated return site (campuses/companies/departments). */
export function officeStudioHref({ officeKey, zone = null, memberKey = null } = {}) {
  if (!isValidOfficeKey(officeKey)) return null;
  const params = new URLSearchParams({ [OFFICE_QUERY_PARAM]: officeKey });
  if (zone !== null || memberKey) {
    const returnUrl = buildCampusReturnUrl({
      zone: zone ?? 'all',
      memberKey: isValidOfficeKey(memberKey) ? memberKey : officeKey,
    });
    params.set(OFFICE_RETURN_PARAM, returnUrl);
  }
  return `/office3d.html?${params.toString()}`;
}

/**
 * Strict return-parameter validation: only the fixed same-origin campus path
 * with a single optional zone and member parameter is accepted. Anything else
 * (absolute URLs, protocol-relative URLs, other paths, tokens, duplicates,
 * encoded paths, fragments) is rejected and the caller must use a safe park
 * entry fallback instead.
 */
export function sanitizeOfficeReturnUrl(raw, { origin = 'http://127.0.0.1' } = {}) {
  if (typeof raw !== 'string') return null;
  const text = raw;
  if (!text || text.length > 512) return null;
  if (!text.startsWith('/') || text.startsWith('//')) return null;
  if (text.includes('\\') || text.includes('#') || /[\u0000-\u001f\u007f\s]/.test(text)) return null;
  const queryIndex = text.indexOf('?');
  const pathPart = queryIndex === -1 ? text : text.slice(0, queryIndex);
  if (pathPart !== CAMPUS_OVERVIEW_PATH) return null;
  const queryPart = queryIndex === -1 ? '' : text.slice(queryIndex + 1);
  if (queryPart.length > 400) return null;
  let base;
  try { base = new URL(origin); } catch { return null; }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') return null;
  const params = new URLSearchParams(queryPart);
  const seen = new Set();
  let zone = 'all';
  let memberKey = null;
  for (const [key, value] of params) {
    if (seen.has(key)) return null;
    seen.add(key);
    if (key === 'zone') {
      const normalized = normalizeCampusZoneKey(value);
      if (!normalized) return null;
      zone = normalized;
    } else if (key === 'member') {
      if (!isValidOfficeKey(value)) return null;
      memberKey = value;
    } else {
      return null;
    }
  }
  return buildCampusReturnUrl({ zone, memberKey });
}

/**
 * Resolve the persistent "返回园区" target. Valid return params win; direct
 * visits / refreshes (or malformed return params) fall back to a safe campus
 * entry derived from the loaded office projection (its zone + this member),
 * or plain /campus-overview.html when no office is available (e.g. bad key).
 */
export function resolveOfficeParkTarget({ returnRaw = null, office = null, origin = 'http://127.0.0.1' } = {}) {
  const sanitized = sanitizeOfficeReturnUrl(returnRaw, { origin });
  if (sanitized) return { href: sanitized, source: 'return', fallback: false };
  const fallbackHref = buildCampusReturnUrl({
    zone: office ? officeZoneKey(office) : 'all',
    memberKey: office && isValidOfficeKey(office.officeKey) ? office.officeKey : null,
  });
  return { href: fallbackHref, source: 'fallback', fallback: true };
}

export function officeReturnHrefFromLocation(locationLike, office = null) {
  let origin = 'http://127.0.0.1';
  let raw = null;
  try {
    const url = new URL(
      locationLike && typeof locationLike === 'object' && 'href' in locationLike
        ? locationLike.href
        : String(locationLike || ''),
      'http://127.0.0.1',
    );
    origin = url.origin;
    raw = url.searchParams.get(OFFICE_RETURN_PARAM);
  } catch { /* keep defaults */ }
  return resolveOfficeParkTarget({ returnRaw: raw, office, origin });
}

/** Link back to the same member's operation panel (chat/job tab preserved). */
export function officeMemberPanelUrl(office, panel = 'summary') {
  return buildCampusReturnUrl({
    zone: officeZoneKey(office),
    memberKey: office && isValidOfficeKey(office.officeKey) ? office.officeKey : null,
    panel,
  });
}

export function isValidMuseAccountUuid(value) {
  return typeof value === 'string' && ACCOUNT_UUID_RE.test(value.trim());
}

/** Validate the owner-only account-binding response before any desktop IPC. */
export function normalizeAccountBinding(binding, { officeKey = null } = {}) {
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) {
    throw new Error('账号绑定响应为空');
  }
  if (officeKey !== null && binding.officeKey !== undefined && binding.officeKey !== officeKey) {
    throw new Error('账号绑定的办公室标识与当前成员不一致');
  }
  const providerId = typeof binding.providerId === 'string' ? binding.providerId.trim() : '';
  const accountUuid = typeof binding.accountUuid === 'string' ? binding.accountUuid.trim() : '';
  if (providerId !== 'muse') {
    throw new Error('该成员的提供者不是 Muse，无法打开 Muse 云端对话页');
  }
  if (!isValidMuseAccountUuid(accountUuid)) {
    throw new Error('该成员缺少可打开的 Muse 账号绑定');
  }
  return Object.freeze({ providerId, accountUuid });
}

export function officeApiPath(officeKey) {
  return `/api/campus/org/offices/${encodeURIComponent(officeKey)}`;
}

/**
 * Validate the single-member API response before any 3D scene or UI identity
 * is committed. A missing/mismatched officeKey must fail closed rather than
 * silently falling back to the Muse 10/13 sample studios.
 */
export function normalizeOfficePayload(data, expectedKey) {
  if (!isValidOfficeKey(expectedKey)) {
    throw new Error('缺少有效的稳定办公室标识（officeKey）');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('组织办公室返回为空');
  }
  if (data.officeKey !== expectedKey) {
    throw new Error('返回的办公室标识与地址不一致');
  }
  if (typeof data.memberId !== 'string' || !data.memberId.trim()) {
    throw new Error('办公室数据缺少稳定成员 ID');
  }
  if (typeof data.displayName !== 'string' || !data.displayName.trim()) {
    throw new Error('办公室数据缺少成员显示名称');
  }
  if (typeof data.providerId !== 'string' || !data.providerId.trim()) {
    throw new Error('办公室数据缺少提供者标识');
  }
  if (data.affiliation !== undefined && (data.affiliation === null || typeof data.affiliation !== 'object' || Array.isArray(data.affiliation))) {
    throw new Error('办公室数据归属格式无效');
  }
  if (data.capabilities !== undefined && (data.capabilities === null || typeof data.capabilities !== 'object' || Array.isArray(data.capabilities))) {
    throw new Error('办公室能力数据格式无效');
  }
  return Object.freeze({
    ...data,
    officeKey: data.officeKey,
    memberId: data.memberId.trim(),
    displayName: data.displayName.trim(),
    providerId: data.providerId.trim(),
  });
}

const OFFICE_PALETTES = Object.freeze([
  Object.freeze({ key: 'rust', label: '陶土', accent: 0xc27a5e, accentDeep: 0xa95c42 }),
  Object.freeze({ key: 'mist-blue', label: '雾蓝', accent: 0x7086a6, accentDeep: 0x566b8a }),
  Object.freeze({ key: 'sage', label: '鼠尾草', accent: 0x8c9b7f, accentDeep: 0x667a5f }),
  Object.freeze({ key: 'mustard', label: '芥末黄', accent: 0xd8a64e, accentDeep: 0xa9792d }),
  Object.freeze({ key: 'plum', label: '梅紫', accent: 0xa27a95, accentDeep: 0x7b566f }),
  Object.freeze({ key: 'celadon', label: '青瓷', accent: 0x6f9b99, accentDeep: 0x4e7775 }),
]);

function hashOfficeKey(officeKey) {
  let hash = 2166136261;
  for (let i = 0; i < officeKey.length; i += 1) {
    hash ^= officeKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Deterministic appearance from the stable member key, not the display name.
 * Future customization can pass `office.appearance` or install
 * `window.MuseCampusOfficeAppearance.resolve(officeKey)` returning
 * `{ accent, accentDeep, label? }`; the key/address never changes.
 */
export function deriveOfficeAppearance(officeKey) {
  if (!isValidOfficeKey(officeKey)) {
    throw new Error('无法为无效 officeKey 派生外观');
  }
  const palette = OFFICE_PALETTES[hashOfficeKey(officeKey) % OFFICE_PALETTES.length];
  return {
    ...palette,
    source: 'derived',
    derivedFrom: 'officeKey',
  };
}

export function resolveOfficeAppearance(officeKey, override = null, hook = null) {
  const derived = deriveOfficeAppearance(officeKey);
  const hookValue = hook && typeof hook.resolve === 'function' ? hook.resolve(officeKey) : null;
  const custom = override && typeof override === 'object'
    ? override
    : hookValue && typeof hookValue === 'object'
      ? hookValue
      : null;
  if (custom && Number.isFinite(custom.accent) && Number.isFinite(custom.accentDeep)) {
    return {
      ...derived,
      ...custom,
      source: 'custom',
      derivedFrom: 'officeKey',
    };
  }
  return derived;
}

export function officeRoleLabel(office) {
  if (!office) return '成员';
  if (office.inTalentPool) return '待聘成员';
  if (office.isCompanyManager) return '公司经理';
  if (office.isDepartmentHead) return '部门负责人';
  return office.role === 'manager' ? '经理' : '成员';
}

export function officeAffiliationLabel(office) {
  const affiliation = office && office.affiliation ? office.affiliation : {};
  if (office && office.inTalentPool) return '人才招聘市场（待聘）';
  if (affiliation.type === 'talent_pool') return '人才招聘市场（待聘）';
  if (affiliation.type === 'brand') {
    return [affiliation.companyName, affiliation.departmentName].filter(Boolean).join(' / ') || '品牌子公司';
  }
  if (affiliation.type === 'direct') {
    return ['集团直属', affiliation.departmentName].filter(Boolean).join(' / ');
  }
  return [affiliation.companyName, affiliation.departmentName].filter(Boolean).join(' / ') || '未分配部门';
}

export function buildOfficeIdentity(office) {
  const appearance = resolveOfficeAppearance(
    office.officeKey,
    office.appearance || null,
    typeof globalThis !== 'undefined' ? globalThis.MuseCampusOfficeAppearance : null,
  );
  const role = officeRoleLabel(office);
  const affiliation = officeAffiliationLabel(office);
  const name = office.displayName;
  return Object.freeze({
    kind: 'office',
    id: office.officeKey,
    officeKey: office.officeKey,
    memberId: office.memberId,
    name,
    museName: name,
    role,
    affiliation,
    shortRole: `${role} · ${affiliation}`,
    label: `${name} · ${role}`,
    title: `${name} 的专属办公室`,
    doorplate: Object.freeze({
      name,
      title: role,
      affiliation,
      officeKey: office.officeKey,
    }),
    greetings: Object.freeze([
      `嗨，我是 ${name}，欢迎来到我的专属办公室。`,
      `${name} 在呢，今天也一起把事情做好吧。`,
      `这里是我的专属办公室，门牌号 ${office.officeKey}。`,
    ]),
    appearance,
    providerId: office.providerId,
    accountLinked: office.accountLinked === true,
    inTalentPool: office.inTalentPool === true,
    source: office,
  });
}

/**
 * The 3D page only exposes an honest desktop-continuation path. The office
 * projection never returns an account UUID, and the sample Muse 10/13 roster
 * is not a valid fallback for an organization member.
 */
export function buildOfficeChatState(office) {
  if (!office) {
    return {
      status: 'error',
      targetName: '未知成员',
      officeKey: null,
      memberId: null,
      providerId: null,
      accountLinked: false,
      reason: '成员办公室尚未加载，无法确定对话目标。',
      continuation: '请返回集团组织重新进入该成员的办公室。',
      fallbackBlocked: true,
    };
  }
  const linked = office.accountLinked === true;
  return {
    status: 'unlinked',
    targetName: office.displayName,
    officeKey: office.officeKey,
    memberId: office.memberId,
    providerId: office.providerId,
    accountLinked: linked,
    reason: linked
      ? '办公室投影显示已登记组织账号（accountLinked=true），但这不代表桌面端已登录或可发信；本页只在桌面端受控路径中按稳定 officeKey 核对 providerId + accountUuid 后打开该账号自己的 Muse 云端对话页，不按显示名猜账号、不自动登录、不发送消息，也不会回落到 Muse 10/13。'
      : '办公室投影显示尚未登记组织账号（accountLinked=false），无法打开绑定的 Muse 云端会话；本页不会按显示名猜账号、自动登录或发送消息，也不会回落到 Muse 10/13。',
    continuation: `已登记组织账号不等于桌面单聊已连接。请在桌面端 Muse Creative Campus（Electron）中按成员「${office.displayName}」的稳定办公室标识 ${office.officeKey} 打开其绑定的 Muse 云端对话页；普通浏览器不能直接唤起桌面端会话，可一键回到园区成员面板继续。`,
    fallbackBlocked: true,
  };
}
