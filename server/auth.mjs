import crypto from "node:crypto";
import net from "node:net";

export const PERMISSION_KEYS = [
  "query:use",
  "watcher:create",
  "push:subscribe",
  "admin:access",
];

export const PERMISSION_LABELS = {
  "query:use": "查詢班次與餘票",
  "watcher:create": "建立與管理盯票",
  "push:subscribe": "接收推播通知",
  "admin:access": "管理員後台操作",
};

export function defaultPermissionsForRole(role) {
  if (role === "admin") {
    return ["query:use", "watcher:create", "push:subscribe", "admin:access"];
  }
  return ["query:use", "watcher:create", "push:subscribe"];
}

export function sanitizePermissions(perms, role = "user") {
  if (!Array.isArray(perms)) {
    return defaultPermissionsForRole(role);
  }
  const allowed = new Set(PERMISSION_KEYS);
  const unique = [];
  for (const p of perms) {
    const k = String(p || "").trim();
    if (allowed.has(k) && !unique.includes(k)) {
      unique.push(k);
    }
  }
  return unique;
}

export function hashPassword(password) {
  const pw = String(password || "");
  if (pw.length < 4) {
    throw new Error("密碼長度至少需 4 個字元");
  }
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(pw, salt, 64).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password, storedHash) {
  const pw = String(password || "");
  const parts = String(storedHash || "").split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hex] = parts;
  if (!salt || !hex) return false;
  try {
    const derived = crypto.scryptSync(pw, salt, 64);
    const expected = Buffer.from(hex, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function signSignedToken(payload, secret, ttlSec = 7 * 24 * 3600) {
  const nowSec = Math.floor(Date.now() / 1000);
  const fullPayload = {
    ...payload,
    iat: nowSec,
    exp: nowSec + ttlSec,
  };
  const body = Buffer.from(JSON.stringify(fullPayload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifySignedToken(token, secret) {
  const parts = String(token || "").split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  const expectedSig = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  const actualBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.exp === "number" && Math.floor(Date.now() / 1000) > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader) {
  const out = {};
  const raw = String(cookieHeader || "");
  if (!raw) return out;
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export function createPkcePair() {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

function normalizeUrlNoTrailingSlash(url) {
  return String(url || "").trim().replace(/\/+$/, "");
}

function decodeJwtPart(b64u) {
  return JSON.parse(Buffer.from(b64u, "base64url").toString("utf8"));
}

function jwtAlgToNodeHash(alg) {
  switch (alg) {
    case "RS256":
    case "PS256":
    case "ES256":
      return "sha256";
    case "RS384":
    case "PS384":
    case "ES384":
      return "sha384";
    case "RS512":
    case "PS512":
    case "ES512":
      return "sha512";
    default:
      return null;
  }
}

/**
 * Verify an OIDC ID Token JWT against a JWKS key set and expected claims.
 */
export function verifyJwtWithJwks(idToken, jwks, expected = {}) {
  const parts = String(idToken || "").split(".");
  if (parts.length !== 3) {
    throw new Error("無效的 ID Token 格式");
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = decodeJwtPart(headerB64);
  const claims = decodeJwtPart(payloadB64);

  const alg = String(header?.alg || "");
  const hashAlg = jwtAlgToNodeHash(alg);
  if (!hashAlg) {
    throw new Error(`不支援的 ID Token 簽章演算法: ${alg}`);
  }

  const keys = Array.isArray(jwks?.keys) ? jwks.keys : [];
  const candidates = header?.kid
    ? keys.filter((k) => k.kid === header.kid)
    : keys;
  if (candidates.length === 0) {
    throw new Error("JWKS 找不到對應的簽章金鑰");
  }

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
  const signature = Buffer.from(sigB64, "base64url");

  let verified = false;
  for (const jwk of candidates) {
    try {
      const publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
      if (alg.startsWith("ES")) {
        verified = crypto.verify(
          hashAlg,
          signingInput,
          { key: publicKey, dsaEncoding: "ieee-p1363" },
          signature,
        );
      } else if (alg.startsWith("PS")) {
        verified = crypto.verify(
          hashAlg,
          signingInput,
          {
            key: publicKey,
            padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
            saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
          },
          signature,
        );
      } else {
        verified = crypto.verify(hashAlg, signingInput, publicKey, signature);
      }
      if (verified) break;
    } catch {
      // Try next candidate JWK
    }
  }

  if (!verified) {
    throw new Error("ID Token 簽章驗證失敗");
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof claims.exp === "number" && nowSec > claims.exp + 60) {
    throw new Error("ID Token 已過期");
  }
  if (expected.issuer) {
    const actualIss = normalizeUrlNoTrailingSlash(claims.iss);
    const expectedIss = normalizeUrlNoTrailingSlash(expected.issuer);
    if (actualIss !== expectedIss) {
      throw new Error(`ID Token issuer 不符 (${claims.iss})`);
    }
  }
  if (expected.clientId) {
    const audList = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audList.includes(expected.clientId)) {
      throw new Error("ID Token audience 不符");
    }
  }
  if (expected.nonce && claims.nonce !== expected.nonce) {
    throw new Error("ID Token nonce 驗證失敗");
  }

  return claims;
}

export function buildPublicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName || user.username,
    email: user.email || "",
    provider: user.provider || "local",
    groups: Array.isArray(user.groups) ? user.groups : [],
    role: user.role === "admin" ? "admin" : "user",
    permissions: sanitizePermissions(user.permissions, user.role),
    enabled: user.enabled !== false,
    createdAt: user.createdAt || null,
    lastLoginAt: user.lastLoginAt || null,
  };
}

export function normalizeAuthConfig(raw = {}, env = process.env) {
  const accessModeRaw = raw.accessMode ?? env.AUTH_ACCESS_MODE;
  const accessMode = accessModeRaw === "authenticated_only" ? "authenticated_only" : "public";
  const issuerUrl = normalizeUrlNoTrailingSlash(raw.issuerUrl ?? env.AUTHENTIK_ISSUER ?? "");
  const clientId = String(raw.clientId ?? env.AUTHENTIK_CLIENT_ID ?? "").trim();
  const clientSecret = String(raw.clientSecret ?? env.AUTHENTIK_CLIENT_SECRET ?? "").trim();
  const redirectUri = String(raw.redirectUri ?? env.AUTHENTIK_REDIRECT_URI ?? "").trim();
  const scopes = String(raw.scopes ?? env.AUTHENTIK_SCOPES ?? "openid profile email groups").trim() || "openid profile email groups";
  const adminGroup = String(raw.adminGroup ?? env.AUTHENTIK_ADMIN_GROUP ?? "authentik Admins").trim();

  return {
    accessMode,
    allowLocalLogin: raw.allowLocalLogin !== undefined ? Boolean(raw.allowLocalLogin) : true,
    allowSelfRegister: Boolean(raw.allowSelfRegister),
    oidcEnabled:
      raw.oidcEnabled !== undefined
        ? Boolean(raw.oidcEnabled)
        : Boolean(issuerUrl && clientId),
    issuerUrl,
    clientId,
    clientSecret,
    redirectUri,
    scopes,
    adminGroup,
    proxyHeaderEnabled:
      raw.proxyHeaderEnabled !== undefined
        ? Boolean(raw.proxyHeaderEnabled)
        : env.AUTHENTIK_PROXY_AUTH === "true",
    // Optional explicit OIDC endpoint overrides (useful for reverse proxies or tests)
    authorizationEndpoint: String(raw.authorizationEndpoint ?? "").trim(),
    tokenEndpoint: String(raw.tokenEndpoint ?? "").trim(),
    userinfoEndpoint: String(raw.userinfoEndpoint ?? "").trim(),
    jwksUri: String(raw.jwksUri ?? "").trim(),
    endSessionEndpoint: String(raw.endSessionEndpoint ?? "").trim(),
  };
}

/**
 * Normalizes an IP address literal from Reverse Proxy headers or Node sockets.
 */
export function normalizeIp(raw) {
  let candidate = String(raw || "").trim();
  if (!candidate) return "";
  if (candidate.startsWith('"') && candidate.endsWith('"') && candidate.length >= 2) {
    candidate = candidate.slice(1, -1).trim();
  }
  const lower = candidate.toLowerCase();
  if (!candidate || lower === "unknown" || candidate.startsWith("_")) {
    return "";
  }
  if (candidate.startsWith("[")) {
    const closeIdx = candidate.indexOf("]");
    if (closeIdx > 1) {
      candidate = candidate.slice(1, closeIdx);
    }
  } else {
    const firstColon = candidate.indexOf(":");
    const lastColon = candidate.lastIndexOf(":");
    if (firstColon > 0 && firstColon === lastColon && candidate.includes(".")) {
      candidate = candidate.slice(0, firstColon);
    }
  }
  if (candidate.toLowerCase().startsWith("::ffff:")) {
    const mapped = candidate.slice(7);
    if (net.isIPv4(mapped)) {
      candidate = mapped;
    }
  }
  const zoneIdx = candidate.indexOf("%");
  if (zoneIdx > 0) {
    candidate = candidate.slice(0, zoneIdx);
  }
  return net.isIP(candidate) ? candidate : "";
}

function parseRfc7239Forwarded(headerValue) {
  const entries = String(headerValue || "").split(",");
  for (const entry of entries) {
    const directives = entry.split(";");
    for (const directive of directives) {
      const eq = directive.indexOf("=");
      if (eq <= 0) continue;
      if (directive.slice(0, eq).trim().toLowerCase() === "for") {
        const ip = normalizeIp(directive.slice(eq + 1));
        if (ip) return ip;
      }
    }
  }
  return "";
}

/**
 * Extracts real client IP behind Reverse Proxies (Cloudflare, Nginx, Caddy, Traefik, Vite).
 */
export function extractClientIp(req, { trustProxy = true } = {}) {
  if (!req) return "";
  const headers = req.headers || {};

  if (trustProxy) {
    for (const name of ["cf-connecting-ip", "true-client-ip"]) {
      const val = headers[name];
      const raw = Array.isArray(val) ? val[0] : val;
      const ip = normalizeIp(raw);
      if (ip) return ip;
    }

    const xff = headers["x-forwarded-for"];
    const xffRaw = Array.isArray(xff) ? xff.join(",") : String(xff || "");
    if (xffRaw) {
      for (const part of xffRaw.split(",")) {
        const ip = normalizeIp(part);
        if (ip) return ip;
      }
    }

    const forwarded = headers.forwarded;
    const forwardedRaw = Array.isArray(forwarded) ? forwarded.join(",") : String(forwarded || "");
    if (forwardedRaw) {
      const ip = parseRfc7239Forwarded(forwardedRaw);
      if (ip) return ip;
    }

    const xRealIp = headers["x-real-ip"];
    const realRaw = Array.isArray(xRealIp) ? xRealIp[0] : xRealIp;
    const realIp = normalizeIp(realRaw);
    if (realIp) return realIp;
  }

  return (
    normalizeIp(req.socket?.remoteAddress) ||
    normalizeIp(req.connection?.remoteAddress) ||
    "unknown"
  );
}
