// Web push: message encryption (RFC 8291) and sender identification (RFC 8292).
const b64 = (bytes) => Buffer.from(bytes).toString('base64url');
const bytes = (s) => new Uint8Array(Buffer.from(s, 'base64url'));
const utf8 = (s) => new TextEncoder().encode(s);
const join = (...parts) => new Uint8Array(Buffer.concat(parts.map((p) => new Uint8Array(p))));
const P256 = { name: 'ECDH', namedCurve: 'P-256' };

async function hkdf(salt, secret, info, length) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8);
}

// `salt` and `pair` are passed only by the test, to compare with the RFC's worked example.
export async function encrypt(message, keys, salt = crypto.getRandomValues(new Uint8Array(16)), pair) {
  pair ??= await crypto.subtle.generateKey(P256, true, ['deriveBits']);
  const theirs = bytes(keys.p256dh);
  const ours = await crypto.subtle.exportKey('raw', pair.publicKey);
  const shared = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: await crypto.subtle.importKey('raw', theirs, P256, false, []) }, pair.privateKey, 256);
  const secret = await hkdf(bytes(keys.auth), shared, join(utf8('WebPush: info\0'), theirs, ours), 32);
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, secret, utf8('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const iv = await hkdf(salt, secret, utf8('Content-Encoding: nonce\0'), 12);
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, join(utf8(message), [2]));
  return join(salt, [0, 0, 16, 0, 65], ours, sealed);
}

export function publicKey(vapid) {
  const { x, y } = JSON.parse(vapid);
  return b64(join([4], bytes(x), bytes(y)));
}

// Returns the push service's HTTP status. 404 and 410 mean the phone is no longer subscribed.
export async function send(subscription, message, vapid, contact) {
  const { kty, crv, x, y, d } = JSON.parse(vapid);
  const key = await crypto.subtle.importKey('jwk', { kty, crv, x, y, d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const part = (value) => b64(utf8(JSON.stringify(value)));
  const claims = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({
    aud: new URL(subscription.endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact,
  })}`;
  const signature = b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(claims)));
  const response = await fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      authorization: `vapid t=${claims}.${signature}, k=${publicKey(vapid)}`,
      'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '43200', urgency: 'high',
    },
    body: await encrypt(message, subscription.keys),
    signal: AbortSignal.timeout(15_000),
  });
  return response.status;
}
