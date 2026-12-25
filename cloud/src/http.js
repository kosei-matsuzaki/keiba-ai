export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** `body` が文字列かストリームなら、JSON としてそのまま返す。 */
export function json(body, status = 200) {
  return new Response(typeof body === 'string' || body instanceof ReadableStream ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
