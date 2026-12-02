import crypto from "node:crypto";

/**
 * Zero-dependency W3C Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID ES256) helper.
 */

export function toBase64Url(buf) {
  return Buffer.from(buf)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/g, "");
}

export function fromBase64Url(str) {
  const normalized = str.replaceAll("-", "+").replaceAll("_", "/");
  const pad = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + "=".repeat(pad), "base64");
}

/**
 * Generate a P-256 VAPID keypair.
 * publicKey: 65-byte uncompressed point in base64url (for PushManager.subscribe applicationServerKey).
 * privateKeyJwk: JWK object for ES256 signing.
 */
export function generateVapidKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const pubJwk = publicKey.export({ format: "jwk" });
  const privJwk = privateKey.export({ format: "jwk" });
  const rawPublic = Buffer.concat([
    Buffer.from([0x04]),
    fromBase64Url(pubJwk.x),
    fromBase64Url(pubJwk.y),
  ]);
  return {
    publicKey: toBase64Url(rawPublic),
    privateKeyJwk: privJwk,
  };
}

/**
 * Create RFC 8292 VAPID Authorization header value ("vapid t=..., k=...").
 */
export function signVapidAuth(endpoint, subject, vapidKeys, nowSec = Math.floor(Date.now() / 1000)) {
  const url = new URL(endpoint);
  const audience = `${url.protocol}//${url.host}`;
  const header = toBase64Url(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const payload = toBase64Url(
    JSON.stringify({
      aud: audience,
      exp: nowSec + 12 * 3600,
      sub: subject,
    }),
  );
  const unsigned = `${header}.${payload}`;
  const keyObj = crypto.createPrivateKey({ key: vapidKeys.privateKeyJwk, format: "jwk" });
  const sig = crypto.sign("sha256", Buffer.from(unsigned, "utf8"), {
    key: keyObj,
    dsaEncoding: "ieee-p1363",
  });
  return `vapid t=${unsigned}.${toBase64Url(sig)}, k=${vapidKeys.publicKey}`;
}

/**
 * Encrypt plaintext buffer with RFC 8291 Content-Encoding: aes128gcm.
 */
export function encryptWebPushPayload(subscription, plaintextInput) {
  const p256dh = subscription?.keys?.p256dh;
  const auth = subscription?.keys?.auth;
  if (!p256dh || !auth) {
    throw new Error("PushSubscription 缺少 keys.p256dh 或 keys.auth");
  }

  const uaPublic = fromBase64Url(p256dh);
  const authSecret = fromBase64Url(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error("PushSubscription keys.p256dh 必須為 65-byte 未壓縮 P-256 公鑰");
  }

  const asEcdh = crypto.createECDH("prime256v1");
  asEcdh.generateKeys();
  const asPublic = asEcdh.getPublicKey(undefined, "uncompressed");
  const ecdhSecret = asEcdh.computeSecret(uaPublic);

  const salt = crypto.randomBytes(16);

  // RFC 8291 Section 3.3:
  // PRK_key = HKDF-Extract(auth_secret, ecdh_secret)
  // key_info = "WebPush: info\x00" || ua_public || as_public
  // IKM = HKDF-Expand(PRK_key, key_info, 32)
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\x00", "ascii"),
    uaPublic,
    asPublic,
  ]);
  const ikm = Buffer.from(crypto.hkdfSync("sha256", ecdhSecret, authSecret, keyInfo, 32));

  // RFC 8188 aes128gcm:
  // CEK = HKDF-Expand(PRK, "Content-Encoding: aes128gcm\x00", 16)
  // NONCE = HKDF-Expand(PRK, "Content-Encoding: nonce\x00", 12)
  const cek = Buffer.from(
    crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\x00", "ascii"), 16),
  );
  const nonce = Buffer.from(
    crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\x00", "ascii"), 12),
  );

  const plaintext = Buffer.isBuffer(plaintextInput)
    ? plaintextInput
    : Buffer.from(String(plaintextInput), "utf8");
  const padded = Buffer.concat([plaintext, Buffer.from([0x02])]);

  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  // 86-byte aes128gcm header: salt(16) || rs(4 BE=4096) || idlen(1=65) || as_public(65)
  const rsBuf = Buffer.alloc(4);
  rsBuf.writeUInt32BE(4096, 0);
  const header = Buffer.concat([salt, rsBuf, Buffer.from([asPublic.length]), asPublic]);

  return Buffer.concat([header, encrypted]);
}

/**
 * Send encrypted Web Push notification to a browser push endpoint.
 */
export async function sendWebPush(
  subscription,
  payload,
  vapidKeys,
  { subject = "mailto:admin@tra-redesign.local", ttl = 300, fetchImpl = globalThis.fetch } = {},
) {
  const endpoint = subscription?.endpoint;
  if (!endpoint) {
    throw new Error("PushSubscription 缺少 endpoint");
  }

  const jsonBytes = Buffer.from(JSON.stringify(payload), "utf8");
  const body = encryptWebPushPayload(subscription, jsonBytes);
  const authorization = signVapidAuth(endpoint, subject, vapidKeys);

  const resp = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      Authorization: authorization,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(ttl),
      Urgency: "high",
    },
    body,
  });

  const gone = resp.status === 404 || resp.status === 410;
  return {
    ok: resp.ok,
    status: resp.status,
    gone,
    responseText: resp.ok ? "" : await resp.text().catch(() => ""),
  };
}
