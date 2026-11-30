import type { FastifySchema } from 'fastify';

import { randomBase64url } from '@app/lib/utils/index.ts';
import type { Reply, Request } from '@app/routes/type.ts';

/** 签名 double-submit cookie：cookie 由 `@fastify/cookie` 签名，token 绑定当前用户，提交时同时比对两者。 */
export class CSRF {
  async newToken(req: Request<FastifySchema>, reply: Reply<FastifySchema>): Promise<string> {
    const currentSignedCsrfSecretCookie = req.cookies['csrf-secret'];
    if (currentSignedCsrfSecretCookie) {
      const r = req.unsignCookie(currentSignedCsrfSecretCookie);
      if (r.valid) {
        return currentSignedCsrfSecretCookie;
      }
    }

    const token = req.auth.userID.toString() + ':' + (await randomBase64url(30));
    const v = reply.signCookie(token);
    reply.cookie('csrf-secret', v, { httpOnly: true, secure: true });
    return v;
  }

  verifyToken(token: string, req: Request<FastifySchema>): boolean {
    if (token !== req.cookies['csrf-secret']) {
      return false;
    }

    const r = req.unsignCookie(token);
    if (!r.valid) {
      return false;
    }

    return r.value.startsWith(req.auth.userID.toString() + ':');
  }
}
