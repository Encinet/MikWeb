import { isChatScope } from '@/modules/auth/model/auth-validation';
import { isRecord } from '@/shared/lib/is-record';

export type ChatDenial = { ok: false; status: number; error: string; retryAfterMs?: number };
export type ChatAuthorizationResult = { ok: true } | ChatDenial;
export type ChatAdmissionResult = { ok: true; ticket: string } | ChatDenial;

function requestChat(body: object, chatScope: string, signal: AbortSignal) {
  if (!isChatScope(chatScope)) throw new Error('invalid_chat_scope');
  return fetch('/api/chat/connect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, chatScope }),
    cache: 'no-store',
    redirect: 'error',
    signal,
  });
}

async function denial(response: Response, signal: AbortSignal): Promise<ChatDenial> {
  const payload: unknown = await response.json().catch(() => null);
  signal.throwIfAborted();
  const body = isRecord(payload) ? payload : {};
  const error = typeof body.error === 'string' ? body.error : 'chat_unavailable';
  const retryAfter = body.retryAfterSeconds;
  const retryAfterMs =
    response.status === 429 &&
    typeof retryAfter === 'number' &&
    Number.isSafeInteger(retryAfter) &&
    retryAfter > 0
      ? Math.min(retryAfter, 60) * 1000
      : undefined;
  return { ok: false, status: response.status, error, retryAfterMs };
}

export async function admitChat(
  chatScope: string,
  signal: AbortSignal,
): Promise<ChatAdmissionResult> {
  const response = await requestChat({ type: 'admit' }, chatScope, signal);
  if (!response.ok) return denial(response, signal);
  const body: unknown = await response.json();
  if (!isRecord(body) || typeof body.ticket !== 'string') throw new Error('invalid_chat_ticket');
  return { ok: true, ticket: body.ticket };
}

export async function authorizeChat(
  connectionId: string,
  channelBinding: string,
  signal: AbortSignal,
  chatScope: string,
): Promise<ChatAuthorizationResult> {
  const response = await requestChat(
    { type: 'authorize', connectionId, channelBinding },
    chatScope,
    signal,
  );
  if (!response.ok) return denial(response, signal);
  const body: unknown = await response.json();
  signal.throwIfAborted();
  if (!isRecord(body) || body.ok !== true) throw new Error('invalid_response');
  return { ok: true };
}
