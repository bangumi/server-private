import * as lo from 'lodash-es';
import t, { type Static } from 'typebox';

export type IScope = Static<typeof Scope>;
export const Scope = t.Object({
  'read:collection': t.Optional(t.Boolean({ default: false })),
  'write:collection': t.Optional(t.Boolean({ default: false })),

  'read:indices': t.Optional(t.Boolean({ default: false })),
  'write:indices': t.Optional(t.Boolean({ default: false })),

  // above is default scope permission, to not break existing API

  'read:topic': t.Optional(t.Boolean({ default: false })),
  'write:topic': t.Optional(t.Boolean({ default: false })),

  'read:wiki': t.Optional(t.Boolean({ default: false })),
  'write:wiki': t.Optional(t.Boolean({ default: false })),

  'read:relationship': t.Optional(t.Boolean({ default: false })),
  'write:relationship': t.Optional(t.Boolean({ default: false })),

  'read:notify': t.Optional(t.Boolean({ default: false })),
  'write:notify': t.Optional(t.Boolean({ default: false })),

  'read:user': t.Optional(t.Boolean({ default: false })),
  'write:user': t.Optional(t.Boolean({ default: false })),
});

export const ScopeDescription: Record<keyof IScope, string> = {
  'read:collection': '获取用户收藏',
  'write:collection': '修改用户收藏',
  'read:indices': '读取目录',
  'write:indices': '修改目录',
  'read:topic': '获取讨论',
  'write:topic': '发帖/回帖',
  'read:wiki': '获取维基数据',
  'write:wiki': '进行维基编辑',
  'read:relationship': '获取黑名单',
  'write:relationship': '关注/取关、拉黑/移出黑名单',
  'read:notify': '获取通知',
  'write:notify': '标记通知为已读',
  'read:user': '获取账号设置',
  'write:user': '修改账号设置',
};

/** PHP `AppCore::getDefaultOAuthScopes()`，用于没有记录 scope 的 legacy client */
export const EpochDefaultScope: () => IScope = () => ({
  'read:collection': true,
  'write:collection': true,
  'read:indices': true,
  'write:indices': true,
  'read:relationship': true,
  'write:relationship': true,
  'read:notify': true,
  'write:notify': true,
  'read:wiki': true,
  'read:user': true,
  'write:user': true,
});

/** PHP `AppCore::getLegacyOAuthScopes()`，用于没有记录 scope 的 legacy token */
export const LegacyDefaultScope: () => IScope = () => ({
  'read:collection': true,
  'write:collection': true,
  'read:indices': true,
  'write:indices': true,
});

/** `null` 表示该凭据不受 scope 限制，仅用于个人令牌和站点自身登录； OAuth token 的 scope 总是显式数组。 */
export type TokenScope = readonly string[] | null;

function isLegacyScopeColumn(
  raw: string | null | undefined,
): raw is null | undefined | '' | 'null' {
  return raw === null || raw === undefined || raw === '' || raw === 'null';
}

function parseExplicitScopeColumn(raw: string, allowObject: boolean): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }

  let names: unknown[];
  if (Array.isArray(parsed)) {
    names = parsed;
  } else if (allowObject && typeof parsed === 'object' && parsed !== null) {
    names = Object.entries(parsed)
      .filter(([, enabled]) => enabled === true)
      .map(([name]) => name);
  } else {
    return [];
  }

  return names.filter(
    (name): name is string => typeof name === 'string' && name in Scope.properties,
  );
}

/**
 * 解析 `chii_oauth_clients.scope`，与 PHP `AppCore::getClientOAuthScopes` 保持一致。 legacy client 使用默认
 * scope 集合；只有 JSON 数组按显式列表解析，未知 scope 被过滤。
 */
export function parseClientScopeColumn(raw: string | null | undefined): string[] {
  if (isLegacyScopeColumn(raw)) {
    return Object.keys(EpochDefaultScope());
  }

  return parseExplicitScopeColumn(raw, false);
}

/**
 * 解析 `chii_oauth_access_tokens.scope` / `chii_oauth_refresh_tokens.scope`，与 PHP
 * `AppCore::parseStoredOAuthScopes` / `OAuthScopeStorage` 保持一致。 legacy token 只授予
 * collection/indices； JSON 数组按显式列表解析；JSON 对象只取值为 `true` 的 scope；其余内容不授予任何 scope。
 */
export function parseScopeColumn(raw: string | null | undefined): string[] {
  if (isLegacyScopeColumn(raw)) {
    return Object.keys(LegacyDefaultScope());
  }

  return parseExplicitScopeColumn(raw, true);
}

/** 写入 scope 列的格式，与 bangumi/server 的 `parseTokenScope` 保持一致 */
export function scopeColumnValue(scopes: readonly string[]): string {
  return JSON.stringify(Object.fromEntries(scopes.map((scope) => [scope, true])));
}

export function hasScope(scope: TokenScope, required: string): boolean {
  return scope === null || scope.includes(required);
}

export function scopeMessage(s: string[]) {
  const messages = [];

  const perm: Record<string, { write?: boolean; read?: boolean }> = {};

  for (const scope of s) {
    const [rw, name] = scope.split(':', 2) as [string, string];
    lo.set(perm, [name, rw], true);
  }

  for (const [scope, info] of Object.entries(perm)) {
    if (info.write) {
      messages.push(['write', ScopeDescription[('write:' + scope) as keyof IScope]]);
    } else {
      messages.push(['read', ScopeDescription[('read:' + scope) as keyof IScope]]);
    }
  }

  return messages;
}
