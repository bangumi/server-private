import { randomUUID } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

export function generateRequestId(headers: IncomingHttpHeaders): string {
  const requestID = headers['x-request-id'];

  if (typeof requestID === 'string' && requestID !== '') {
    return requestID;
  }

  return `dummy-prod-${randomUUID()}`;
}
