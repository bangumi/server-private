import { describe, expect, test } from 'vitest';

import { generateRequestId } from './request-id.ts';

describe('generateRequestId', () => {
  test('uses a non-empty x-request-id header', () => {
    expect(generateRequestId({ 'x-request-id': 'cf-ray-123' })).toBe('cf-ray-123');
  });

  test('generates an id when x-request-id is empty', () => {
    expect(generateRequestId({ 'x-request-id': '' })).toMatch(/^dummy-prod-/);
  });

  test('generates a unique id when x-request-id is missing', () => {
    const a = generateRequestId({});
    const b = generateRequestId({});

    expect(a).toMatch(/^dummy-prod-/);
    expect(b).toMatch(/^dummy-prod-/);
    expect(a).not.toBe(b);
  });

  test('generates an id when x-request-id is not a string', () => {
    expect(generateRequestId({ 'x-request-id': ['a', 'b'] })).toMatch(/^dummy-prod-/);
  });
});
