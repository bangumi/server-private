import { expect, test } from 'vitest';

import { fetchPermission, isBanned } from './perm.ts';

test('should detect banned permission', () => {
  expect(isBanned({ ban_visit: true })).toBe(true);
  expect(isBanned({ deleted: true })).toBe(true);
  expect(isBanned({ ban_visit: false, deleted: false })).toBe(false);
  // `user_ban` allows banning others, it doesn't mark the user as banned
  expect(isBanned({ user_ban: true })).toBe(false);
});

test('should fetch permission', async () => {
  await expect(fetchPermission(0)).resolves.toMatchInlineSnapshot(`
    Object {
      "ban_post": true,
      "ban_visit": true,
    }
  `);
});

test('should not fallback to empty permission', async () => {
  await expect(fetchPermission(10)).resolves.toMatchInlineSnapshot(`
    Object {
      "app_erase": true,
      "doujin_subject_lock": true,
      "ep_edit": true,
      "ep_move": true,
      "manage_user": true,
      "manage_user_group": true,
      "mono_erase": true,
      "mono_merge": true,
      "report": true,
      "subject_edit": true,
      "subject_lock": true,
      "subject_refresh": true,
      "subject_related": true,
      "user_list": true,
    }
  `);
});
