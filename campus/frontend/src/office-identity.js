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
      ? '办公室投影显示已登记组织账号（accountLinked=true），但这不代表桌面端已登录或可发信；当前没有经过验证的桌面单聊绑定/受控入口，为避免按显示名猜账号，本页不会自动切换桌面端，也不会回落到 Muse 10/13。'
      : '办公室投影显示尚未登记组织账号（accountLinked=false），桌面单聊未绑定；本页不会回落到 Muse 10/13。',
    continuation: `已登记组织账号不等于桌面单聊已连接。请在桌面端 Muse Creative Campus 中按成员「${office.displayName}」的稳定办公室标识 ${office.officeKey} 核对桌面登录与单聊绑定后继续。`,
    fallbackBlocked: true,
  };
}
