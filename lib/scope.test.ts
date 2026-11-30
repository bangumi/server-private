import { describe, expect, test } from 'vitest';

import {
  EpochDefaultScope,
  hasScope,
  LegacyDefaultScope,
  parseClientScopeColumn,
  parseScopeColumn,
  scopeColumnValue,
} from './scope.ts';

const legacyTokenScopes = Object.keys(LegacyDefaultScope());
const defaultClientScopes = Object.keys(EpochDefaultScope());

describe('parse scope column', () => {
  test('legacy column only grants collection and indices', () => {
    for (const raw of [null, undefined, '', 'null']) {
      expect(parseScopeColumn(raw)).toEqual(legacyTokenScopes);
    }
  });

  test('array column is an explicit scope list', () => {
    expect(parseScopeColumn('["write:collection"]')).toEqual(['write:collection']);
    expect(parseScopeColumn('["read:collection","write:wiki"]')).toEqual([
      'read:collection',
      'write:wiki',
    ]);
  });

  test('space separated column written by legacy site grants nothing', () => {
    expect(parseScopeColumn('read:collection write:collection')).toEqual([]);
    expect(parseScopeColumn('write:wiki')).toEqual([]);
  });

  test('object column only grants enabled scopes', () => {
    expect(parseScopeColumn('{"write:collection":true,"write:wiki":false}')).toEqual([
      'write:collection',
    ]);
    expect(parseScopeColumn('{}')).toEqual([]);
  });

  test('unknown scopes are filtered out', () => {
    expect(parseScopeColumn('["read:collection","unknown:scope"]')).toEqual(['read:collection']);
    expect(parseScopeColumn('{"read:collection":true,"unknown:scope":true}')).toEqual([
      'read:collection',
    ]);
  });

  test('unparsable column grants nothing', () => {
    expect(parseScopeColumn('write:collection,write:wiki')).toEqual([]);
    expect(parseScopeColumn('{"write:collection":true')).toEqual([]);
    expect(parseScopeColumn('"write:collection"')).toEqual([]);
    expect(parseScopeColumn('not a scope')).toEqual([]);
  });
});

describe('parse client scope column', () => {
  test('legacy client gets the default scope set', () => {
    for (const raw of [null, undefined, '', 'null']) {
      expect(parseClientScopeColumn(raw)).toEqual(defaultClientScopes);
    }
  });

  test('explicit client scopes are preserved', () => {
    expect(parseClientScopeColumn('["read:collection","write:collection"]')).toEqual([
      'read:collection',
      'write:collection',
    ]);
  });

  test('empty client scope stays empty', () => {
    expect(parseClientScopeColumn('[]')).toEqual([]);
  });

  test('non-array client scope grants nothing', () => {
    expect(parseClientScopeColumn('{"read:collection":true}')).toEqual([]);
    expect(parseClientScopeColumn('read:collection')).toEqual([]);
  });
});

describe('scope column value', () => {
  test('should be readable by parseScopeColumn', () => {
    const scopes = ['write:collection', 'write:wiki'];

    expect(scopeColumnValue(scopes)).toBe('{"write:collection":true,"write:wiki":true}');
    expect(parseScopeColumn(scopeColumnValue(scopes))).toEqual(scopes);
  });

  test('empty scope is stored as an empty object, not a legacy value', () => {
    expect(scopeColumnValue([])).toBe('{}');
    expect(parseScopeColumn(scopeColumnValue([]))).toEqual([]);
  });
});

describe('has scope', () => {
  test('null scope is not restricted', () => {
    expect(hasScope(null, 'write:wiki')).toBe(true);
  });

  test('empty scope grants nothing', () => {
    expect(hasScope([], 'write:wiki')).toBe(false);
  });

  test('listed scope is granted', () => {
    expect(hasScope(['write:wiki'], 'write:wiki')).toBe(true);
    expect(hasScope(['read:wiki'], 'write:wiki')).toBe(false);
  });
});
