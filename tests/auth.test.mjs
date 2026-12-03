import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PERMISSION_KEYS,
  buildPublicUser,
  createPkcePair,
  defaultPermissionsForRole,
  extractClientIp,
  hashPassword,
  normalizeAuthConfig,
  normalizeIp,
  parseCookies,
  sanitizePermissions,
  signSignedToken,
  verifyJwtWithJwks,
  verifyPassword,
  verifySignedToken,
} from "../server/auth.mjs";
import { createBgWatcherServer } from "../server/index.mjs";

function signJwt(payload, privateKey, header = {}) {
  const fullHeader = { alg: "RS256", typ: "JWT", ...header };
  const h = Buffer.from(JSON.stringify(fullHeader), "utf8").toString("base64url");
  const p = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signingInput = Buffer.from(`${h}.${p}`, "utf8");
  const sig =
    fullHeader.alg === "ES256"
      ? crypto.sign("sha256", signingInput, { key: privateKey, dsaEncoding: "ieee-p1363" })
      : crypto.sign("sha256", signingInput, privateKey);
  return `${h}.${p}.${sig.toString("base64url")}`;
}

function updateCookieJar(jar, headers) {
  const rawList =
    typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : headers.get("set-cookie")
        ? [headers.get("set-cookie")]
        : [];
  for (const entry of rawList) {
    const firstPart = String(entry).split(";")[0];
    const eq = firstPart.indexOf("=");
    if (eq <= 0) continue;
    const name = firstPart.slice(0, eq).trim();
    const val = firstPart.slice(eq + 1).trim();
    if (!val || /Max-Age=0/i.test(entry)) {
      delete jar[name];
    } else {
      jar[name] = val;
    }
  }
}

function cookieHeader(jar) {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

describe("auth primitives (server/auth.mjs)", () => {
  it("hashes and verifies passwords with scrypt", () => {
    const hashed = hashPassword("super-secret-123");
    expect(hashed.startsWith("scrypt$")).toBe(true);
    expect(verifyPassword("super-secret-123", hashed)).toBe(true);
    expect(verifyPassword("wrong-password", hashed)).toBe(false);
    expect(verifyPassword("super-secret-123", "invalid-format")).toBe(false);
    expect(() => hashPassword("123")).toThrow();
  });

  it("signs, verifies, and rejects tampered or expired HMAC tokens", () => {
    const secret = "test-session-secret";
    const token = signSignedToken({ uid: "u-1" }, secret, 60);
    const decoded = verifySignedToken(token, secret);
    expect(decoded?.uid).toBe("u-1");

    const [body, sig] = token.split(".");
    const tamperedBody = Buffer.from(JSON.stringify({ uid: "admin", exp: decoded.exp + 100 })).toString("base64url");
    expect(verifySignedToken(`${tamperedBody}.${sig}`, secret)).toBeNull();
    expect(verifySignedToken(`${body}.wrong-sig`, secret)).toBeNull();

    const expiredToken = signSignedToken({ uid: "u-2" }, secret, -5);
    expect(verifySignedToken(expiredToken, secret)).toBeNull();
  });

  it("creates valid S256 PKCE pairs and parses Cookie headers", () => {
    const { verifier, challenge } = createPkcePair();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    const expectedChallenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    expect(challenge).toBe(expectedChallenge);

    const parsed = parseCookies("a=hello%20world; tra_session=tok.en; empty=");
    expect(parsed).toEqual({
      a: "hello world",
      tra_session: "tok.en",
      empty: "",
    });
  });

  it("verifies RS256 & ES256 ID tokens against JWKS with issuer & nonce checks", () => {
    const now = Math.floor(Date.now() / 1000);
    const { publicKey: rsaPub, privateKey: rsaPriv } = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const rsaJwk = { ...rsaPub.export({ format: "jwk" }), kid: "rsa-key-1", use: "sig" };

    const { publicKey: ecPub, privateKey: ecPriv } = crypto.generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    const ecJwk = { ...ecPub.export({ format: "jwk" }), kid: "ec-key-1", use: "sig" };

    const jwks = { keys: [rsaJwk, ecJwk] };
    const claims = {
      iss: "https://auth.example.com/application/o/tra/",
      aud: "tra-client",
      sub: "authentik-sub-1",
      nonce: "nonce-abc",
      exp: now + 300,
    };

    const rsJwt = signJwt(claims, rsaPriv, { alg: "RS256", kid: "rsa-key-1" });
    const verifiedRs = verifyJwtWithJwks(rsJwt, jwks, {
      issuer: "https://auth.example.com/application/o/tra", // without trailing slash
      clientId: "tra-client",
      nonce: "nonce-abc",
    });
    expect(verifiedRs.sub).toBe("authentik-sub-1");

    const esJwt = signJwt(claims, ecPriv, { alg: "ES256", kid: "ec-key-1" });
    const verifiedEs = verifyJwtWithJwks(esJwt, jwks, {
      issuer: "https://auth.example.com/application/o/tra/",
      clientId: "tra-client",
      nonce: "nonce-abc",
    });
    expect(verifiedEs.sub).toBe("authentik-sub-1");

    expect(() =>
      verifyJwtWithJwks(rsJwt, jwks, {
        issuer: "https://evil.example.com",
        clientId: "tra-client",
        nonce: "nonce-abc",
      }),
    ).toThrow(/issuer/);

    expect(() =>
      verifyJwtWithJwks(rsJwt, jwks, {
        issuer: "https://auth.example.com/application/o/tra/",
        clientId: "tra-client",
        nonce: "wrong-nonce",
      }),
    ).toThrow(/nonce/);
  });

  it("sanitizes permissions, roles, and authConfig defaults", () => {
    expect(defaultPermissionsForRole("admin")).toEqual(PERMISSION_KEYS);
    expect(defaultPermissionsForRole("user")).toEqual(["query:use", "watcher:create", "push:subscribe"]);
    expect(sanitizePermissions(["query:use", "bogus", "query:use", "admin:access"])).toEqual([
      "query:use",
      "admin:access",
    ]);
    expect(
      buildPublicUser({
        id: "u1",
        username: "alice",
        passwordHash: "secret-should-not-leak",
        role: "user",
        permissions: ["query:use"],
      }),
    ).not.toHaveProperty("passwordHash");

    const cfg = normalizeAuthConfig(
      { accessMode: "authenticated_only", issuerUrl: "https://sso.test/o/tra/", clientId: "cid" },
      {},
    );
    expect(cfg.accessMode).toBe("authenticated_only");
    expect(cfg.adminGroup).toBe("authentik Admins");
  });
});

describe("Authentik SSO, user management, permissions & accessMode enforcement", () => {
  const cleanups = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn();
    }
  });

  function setupTestServer(fetchImpl) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tra-auth-"));
    const stateFile = path.join(tmpDir, "watcher-state.json");
    const instance = createBgWatcherServer({
      stateFile,
      disableTicker: true,
      adminPassword: "admin-pass-xyz",
      fetchImpl,
    });
    cleanups.push(async () => {
      await instance.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
    return instance;
  }

  it("completes Authentik OIDC PKCE + JWKS SSO login and syncs adminGroup permission", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "ak-kid-1", use: "sig" };

    let nextProfile = {
      sub: "ak-user-100",
      preferred_username: "ysh_admin",
      name: "YSH Admin",
      email: "ysh@example.com",
      groups: ["authentik Admins", "devops"],
    };

    const instance = setupTestServer(async (url, init) => {
      const u = String(url);
      if (u === "https://sso.example.com/application/o/tra/.well-known/openid-configuration") {
        return new Response(
          JSON.stringify({
            issuer: "https://sso.example.com/application/o/tra/",
            authorization_endpoint: "https://sso.example.com/application/o/authorize/",
            token_endpoint: "https://sso.example.com/application/o/token/",
            userinfo_endpoint: "https://sso.example.com/application/o/userinfo/",
            jwks_uri: "https://sso.example.com/application/o/tra/jwks/",
          }),
          { status: 200 },
        );
      }
      if (u === "https://sso.example.com/application/o/token/") {
        const params = new URLSearchParams(String(init.body));
        expect(params.get("grant_type")).toBe("authorization_code");
        expect(params.get("code_verifier")).toBeTruthy();
        const now = Math.floor(Date.now() / 1000);
        const idToken = signJwt(
          {
            iss: "https://sso.example.com/application/o/tra/",
            aud: "tra-oidc-id",
            sub: nextProfile.sub,
            preferred_username: nextProfile.preferred_username,
            nonce: params.get("code")?.replace("code:", "") || "",
            exp: now + 300,
          },
          privateKey,
          { alg: "RS256", kid: "ak-kid-1" },
        );
        return new Response(
          JSON.stringify({
            access_token: "access-tok-123",
            token_type: "Bearer",
            id_token: idToken,
          }),
          { status: 200 },
        );
      }
      if (u === "https://sso.example.com/application/o/tra/jwks/") {
        return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
      }
      if (u === "https://sso.example.com/application/o/userinfo/") {
        return new Response(JSON.stringify(nextProfile), { status: 200 });
      }
      return new Response(JSON.stringify({ status: 0, data: [] }), { status: 200 });
    });

    await new Promise((resolve) => instance.server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${instance.server.address().port}`;

    // Configure Authentik OIDC & authenticated_only mode as admin
    const cfgResp = await fetch(`${base}/api/admin/auth-config`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-admin-password": "admin-pass-xyz",
      },
      body: JSON.stringify({
        accessMode: "authenticated_only",
        oidcEnabled: true,
        issuerUrl: "https://sso.example.com/application/o/tra/",
        clientId: "tra-oidc-id",
        clientSecret: "tra-oidc-secret",
        adminGroup: "authentik Admins",
      }),
    });
    expect(cfgResp.status).toBe(200);

    // Step 1: Unauthenticated access is blocked in authenticated_only mode
    const blockedTasks = await fetch(`${base}/api/bg/tasks`);
    expect(blockedTasks.status).toBe(401);

    // Step 2: Start OIDC login flow
    const jar = {};
    const loginResp = await fetch(`${base}/api/auth/login`, { redirect: "manual" });
    expect(loginResp.status).toBe(302);
    updateCookieJar(jar, loginResp.headers);
    const authorizeUrl = new URL(loginResp.headers.get("location"));
    expect(authorizeUrl.origin).toBe("https://sso.example.com");
    const stateParam = authorizeUrl.searchParams.get("state");
    const nonceParam = authorizeUrl.searchParams.get("nonce");
    expect(authorizeUrl.searchParams.get("code_challenge_method")).toBe("S256");

    // Step 3: Callback exchanges code & verifies JWKS -> logs in as admin
    const cbResp = await fetch(
      `${base}/api/auth/callback?code=${encodeURIComponent(`code:${nonceParam}`)}&state=${encodeURIComponent(stateParam)}`,
      {
        redirect: "manual",
        headers: { Cookie: cookieHeader(jar) },
      },
    );
    expect(cbResp.status).toBe(302);
    expect(cbResp.headers.get("location")).toBe("/");
    updateCookieJar(jar, cbResp.headers);
    expect(jar.tra_session).toBeTruthy();

    const meResp = await fetch(`${base}/api/auth/me`, {
      headers: { Cookie: cookieHeader(jar) },
    });
    const meJson = await meResp.json();
    expect(meJson.authenticated).toBe(true);
    expect(meJson.user.username).toBe("ysh_admin");
    expect(meJson.user.provider).toBe("authentik");
    expect(meJson.user.role).toBe("admin");
    expect(meJson.user.permissions).toContain("admin:access");

    // Step 4: Admin via SSO session can access /api/admin/overview WITHOUT x-admin-password
    const ssoAdminOverview = await fetch(`${base}/api/admin/overview`, {
      headers: { Cookie: cookieHeader(jar) },
    });
    expect(ssoAdminOverview.status).toBe(200);
    const overviewData = await ssoAdminOverview.json();
    expect(overviewData.authenticated).toBe(true);
    expect(overviewData.users.some((u) => u.username === "ysh_admin")).toBe(true);

    // Step 5: Normal Authentik user (not in adminGroup) does not get admin:access
    nextProfile = {
      sub: "ak-user-200",
      preferred_username: "bob_sso",
      name: "Bob",
      email: "bob@example.com",
      groups: ["rail-users"],
    };
    const bobJar = {};
    const bobLogin = await fetch(`${base}/api/auth/login`, { redirect: "manual" });
    updateCookieJar(bobJar, bobLogin.headers);
    const bobAuthUrl = new URL(bobLogin.headers.get("location"));
    const bobCb = await fetch(
      `${base}/api/auth/callback?code=${encodeURIComponent(`code:${bobAuthUrl.searchParams.get("nonce")}`)}&state=${encodeURIComponent(bobAuthUrl.searchParams.get("state"))}`,
      { redirect: "manual", headers: { Cookie: cookieHeader(bobJar) } },
    );
    updateCookieJar(bobJar, bobCb.headers);

    const bobAdminAttempt = await fetch(`${base}/api/admin/overview`, {
      headers: { Cookie: cookieHeader(bobJar) },
    });
    expect(bobAdminAttempt.status).toBe(401);

    const bobAllowedTasks = await fetch(`${base}/api/bg/tasks`, {
      headers: { Cookie: cookieHeader(bobJar) },
    });
    expect(bobAllowedTasks.status).toBe(200);
  });

  it("supports local user CRUD, fine-grained permission enforcement, account disable, and Authentik proxy headers", async () => {
    const instance = setupTestServer(async () => new Response(JSON.stringify({ status: 0, data: [] }), { status: 200 }));
    await new Promise((resolve) => instance.server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${instance.server.address().port}`;
    const adminHeaders = {
      "Content-Type": "application/json",
      "x-admin-password": "admin-pass-xyz",
    };

    // Enable authenticated_only + proxy header auth, disallow self-register first
    await fetch(`${base}/api/admin/auth-config`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        accessMode: "authenticated_only",
        allowLocalLogin: true,
        allowSelfRegister: false,
        proxyHeaderEnabled: true,
        adminGroup: "authentik Admins",
      }),
    });

    // Self-registration blocked when allowSelfRegister=false
    const blockedReg = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "selfuser", password: "password123" }),
    });
    expect(blockedReg.status).toBe(403);

    // Admin creates user with only query:use permission (no watcher:create, no push:subscribe)
    const createRes = await fetch(`${base}/api/admin/users`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        username: "reader_only",
        displayName: "唯讀使用者",
        password: "reader-password",
        role: "user",
        permissions: ["query:use"],
        enabled: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const createdUser = (await createRes.json()).user;

    // Login locally as reader_only
    const jar = {};
    const loginRes = await fetch(`${base}/api/auth/login-local`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "reader_only", password: "reader-password" }),
    });
    expect(loginRes.status).toBe(200);
    updateCookieJar(jar, loginRes.headers);

    // Permitted: query:use (/api/tra/seat and GET /api/bg/tasks)
    const queryRes = await fetch(`${base}/api/tra/seat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader(jar) },
      body: JSON.stringify({ fromStation: "1000", toStation: "1020" }),
    });
    expect(queryRes.status).toBe(200);

    // Denied: watcher:create -> 403
    const createTaskRes = await fetch(`${base}/api/bg/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader(jar) },
      body: JSON.stringify({ fromStation: "1000", toStation: "1020", date: "2026-12-30" }),
    });
    expect(createTaskRes.status).toBe(403);

    // Denied: push:subscribe -> 403
    const subRes = await fetch(`${base}/api/bg/subscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader(jar) },
      body: JSON.stringify({ endpoint: "https://push.example/x", keys: { p256dh: "a", auth: "b" } }),
    });
    expect(subRes.status).toBe(403);

    // Admin disables reader_only -> existing session is immediately rejected (403)
    const disableRes = await fetch(`${base}/api/admin/users/${createdUser.id}`, {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ enabled: false }),
    });
    expect(disableRes.status).toBe(200);

    const disabledMe = await fetch(`${base}/api/auth/me`, {
      headers: { Cookie: cookieHeader(jar) },
    });
    const disabledMeJson = await disabledMe.json();
    expect(disabledMeJson.authenticated).toBe(false);
    expect(disabledMeJson.accountDisabled).toBe(true);

    const blockedAfterDisable = await fetch(`${base}/api/tra/seat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader(jar) },
      body: JSON.stringify({}),
    });
    expect(blockedAfterDisable.status).toBe(403);

    // Authentik Forward-Auth Proxy headers grant authenticated user session
    const proxyMe = await fetch(`${base}/api/auth/me`, {
      headers: {
        "X-authentik-username": "proxy_alice",
        "X-authentik-name": "Alice Proxy",
        "X-authentik-email": "alice@corp.local",
        "X-authentik-uid": "proxy-uid-1",
        "X-authentik-groups": "authentik Admins|staff",
      },
    });
    const proxyMeJson = await proxyMe.json();
    expect(proxyMeJson.authenticated).toBe(true);
    expect(proxyMeJson.user.username).toBe("proxy_alice");
    expect(proxyMeJson.user.role).toBe("admin");
    expect(proxyMeJson.user.permissions).toContain("admin:access");

    // Admin switches accessMode back to public -> anonymous queries succeed again
    await fetch(`${base}/api/admin/auth-config`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ accessMode: "public" }),
    });
    const publicTasks = await fetch(`${base}/api/bg/tasks`);
    expect(publicTasks.status).toBe(200);

    // Delete local user cleanly
    const delRes = await fetch(`${base}/api/admin/users/${createdUser.id}`, {
      method: "DELETE",
      headers: adminHeaders,
    });
    expect(delRes.status).toBe(200);
  });

  it("extracts real client IP behind Reverse Proxy and records IP + User in audit and task logs", async () => {
    expect(normalizeIp("::ffff:192.0.2.10")).toBe("192.0.2.10");
    expect(normalizeIp("[2001:db8::5]:44321")).toBe("2001:db8::5");
    expect(normalizeIp("203.0.113.5:51234")).toBe("203.0.113.5");
    expect(normalizeIp("_hidden")).toBe("");
    expect(normalizeIp("not-an-ip")).toBe("");

    expect(
      extractClientIp({
        headers: {
          "cf-connecting-ip": "198.51.100.99",
          "x-forwarded-for": "203.0.113.1, 10.0.0.2",
          "x-real-ip": "10.0.0.2",
        },
        socket: { remoteAddress: "::ffff:127.0.0.1" },
      }),
    ).toBe("198.51.100.99");

    expect(
      extractClientIp({
        headers: {
          "x-forwarded-for": "unknown, 203.0.113.45, 172.16.0.1",
        },
        socket: { remoteAddress: "::ffff:127.0.0.1" },
      }),
    ).toBe("203.0.113.45");

    expect(
      extractClientIp({
        headers: {
          forwarded: 'for="[2001:db8:cafe::1]:8443";proto=https, for=10.0.0.1',
        },
        socket: { remoteAddress: "::ffff:127.0.0.1" },
      }),
    ).toBe("2001:db8:cafe::1");

    expect(
      extractClientIp(
        {
          headers: { "x-forwarded-for": "203.0.113.45" },
          socket: { remoteAddress: "::ffff:127.0.0.1" },
        },
        { trustProxy: false },
      ),
    ).toBe("127.0.0.1");

    const instance = setupTestServer(async (url) => {
      if (String(url).endsWith("/commons")) {
        return new Response(
          JSON.stringify({
            status: 0,
            data: { bookTktMinDays: [0], bookTktMaxDays: [28], nonReservedSeatDates: [] },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status: 0, data: [] }), { status: 200 });
    });
    await new Promise((resolve) => instance.server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${instance.server.address().port}`;

    // Admin creates user from proxy IP 10.20.30.40
    const createRes = await fetch(`${base}/api/admin/users`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-admin-password": "admin-pass-xyz",
        "x-forwarded-for": "10.20.30.40, 127.0.0.1",
      },
      body: JSON.stringify({
        username: "proxy_tester",
        password: "tester-password",
        role: "user",
      }),
    });
    expect(createRes.status).toBe(201);

    // User logs in behind Reverse Proxy (X-Forwarded-For client 203.0.113.77)
    const jar = {};
    const loginRes = await fetch(`${base}/api/auth/login-local`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-for": "203.0.113.77, 172.18.0.5",
        "x-real-ip": "172.18.0.5",
      },
      body: JSON.stringify({ username: "proxy_tester", password: "tester-password" }),
    });
    expect(loginRes.status).toBe(200);
    updateCookieJar(jar, loginRes.headers);

    // User runs a TRA query from Reverse Proxy IP 203.0.113.77
    const seatRes = await fetch(`${base}/api/tra/qryseat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieHeader(jar),
        "x-forwarded-for": "203.0.113.77, 172.18.0.5",
      },
      body: JSON.stringify({}),
    });
    expect(seatRes.status).toBe(200);

    // User creates a background watcher task (skipping immediate check first so we can test scheduler check too)
    const futureDate = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Taipei",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(Date.now() + 2 * 86400 * 1000));
    const taskRes = await fetch(`${base}/api/bg/tasks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieHeader(jar),
        "x-forwarded-for": "203.0.113.77, 172.18.0.5",
      },
      body: JSON.stringify({
        fromStation: "1000",
        toStation: "1020",
        date: futureDate,
        startTime: "08:00",
        endTime: "12:00",
        runImmediately: false,
      }),
    });
    expect(taskRes.status).toBe(201);
    const createdTask = (await taskRes.json()).task;

    // Trigger background check directly outside HTTP request context (like ticker)
    await instance.runTaskCheck(createdTask.id);

    const overviewRes = await fetch(`${base}/api/admin/overview`, {
      headers: { "x-admin-password": "admin-pass-xyz" },
    });
    const overview = await overviewRes.json();

    const adminCreateLog = overview.logs.find((l) => l.text.includes("管理員新增使用者：proxy_tester"));
    expect(adminCreateLog?.ip).toBe("10.20.30.40");
    expect(adminCreateLog?.user).toBe("管理員(密碼)");

    const loginLog = overview.logs.find((l) => l.text.includes("使用者登入（本地）：proxy_tester"));
    expect(loginLog?.ip).toBe("203.0.113.77");
    expect(loginLog?.user).toBe("proxy_tester");

    const queryLog = overview.logs.find((l) => l.taskId === "query" && l.text.includes("qryseat"));
    expect(queryLog?.ip).toBe("203.0.113.77");
    expect(queryLog?.user).toBe("proxy_tester");

    const createTaskLog = overview.logs.find(
      (l) => l.taskId === createdTask.id && l.text.includes("建立後台盯票"),
    );
    expect(createTaskLog?.ip).toBe("203.0.113.77");
    expect(createTaskLog?.user).toBe("proxy_tester");

    const scheduledLog = overview.logs.find(
      (l) => l.taskId === createdTask.id && !l.text.includes("建立後台盯票"),
    );
    expect(scheduledLog?.ip).toBe("203.0.113.77 (排程)");
    expect(scheduledLog?.user).toBe("proxy_tester");
  });
});
