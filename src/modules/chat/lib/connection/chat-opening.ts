export const CHAT_SIGNING_KEY_BYTES = 2592;
export const CHAT_TAG_BYTES = 16;

export function chatIdentity(value: string): Uint8Array<ArrayBuffer> {
  if (
    value.length !== Math.ceil((CHAT_SIGNING_KEY_BYTES * 4) / 3) ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  )
    throw new Error('invalid_chat_key');
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) =>
    c.charCodeAt(0),
  );
}

export function chatOpening(ticket: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(ticket)) throw new Error('invalid_chat_ticket');
  const opening = new Uint8Array(64);
  opening.set(
    Uint8Array.from(atob(ticket.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0)),
  );
  crypto.getRandomValues(opening.subarray(32));
  return opening;
}
