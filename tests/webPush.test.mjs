import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBgWatcherServer } from "../server/index.mjs";
import {
  encryptWebPushPayload,
  fromBase64Url,
  generateVapidKeys,
  signVapidAuth,
  toBase64Url,
} from "../server/webPush.mjs";

function decryptAes128Gcm(subscriptionPriv, subscriptionPub, authSecret, payloadBuf) {
  const salt = payloadBuf.subarray(0, 16);
  const rs = payloadBuf.readUInt32BE(16);
  const idLen = payloadBuf[20];
  const asPublic = payloadBuf.subarray(21, 21 + idLen);
  const ciphertextAndTag = payloadBuf.subarray(21 + idLen);
  expect(rs).toBe(4096);

  const ecdhSecret = subscriptionPriv.computeSecret(asPublic);
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\x00", "ascii"),
    subscriptionPub,
    asPublic,
  ]);
  const ikm = Buffer.from(crypto.hkdfSync("sha256", ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(
    crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\x00", "ascii"), 16),
  );
  const nonce = Buffer.from(
    crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\x00", "ascii"), 12),
  );

  const authTag = ciphertextAndTag.subarray(ciphertextAndTag.length - 16);
  const enc = ciphertextAndTag.subarray(0, ciphertextAndTag.length - 16);
  const decipher = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(authTag);
  const dec = Buffer.concat([decipher.update(enc), decipher.final()]);
  // Trailing delimiter byte 0x02 (and optional zero padding)
  expect(dec[dec.length - 1]).toBe(0x02);
  return dec.subarray(0, dec.length - 1).toString("utf8");
}

describe("RFC 8291/8292 Web Push crypto", () => {
  it("generates valid VAPID keys, signs verifiable ES256 JWT, and roundtrip-encrypts payload", () => {
    const vapid = generateVapidKeys();
    const rawPub = fromBase64Url(vapid.publicKey);
    expect(rawPub.length).toBe(65);
    expect(rawPub[0]).toBe(0x04);

    const authHeader = signVapidAuth(
      "https://fcm.googleapis.com/fcm/send/abc",
      "mailto:test@example.com",
      vapid,
      1700000000,
    );
    expect(authHeader.startsWith("vapid t=")).toBe(true);
    const jwt = authHeader.slice("vapid t=".length).split(", k=")[0];
    const [h, p, sigB64] = jwt.split(".");
    const parsedPayload = JSON.parse(fromBase64Url(p).toString("utf8"));
    expect(parsedPayload.aud).toBe("https://fcm.googleapis.com");
    expect(parsedPayload.sub).toBe("mailto:test@example.com");

    const verifyPubKey = crypto.createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: toBase64Url(rawPub.subarray(1, 33)),
        y: toBase64Url(rawPub.subarray(33, 65)),
      },
      format: "jwk",
    });
    const verified = crypto.verify(
      "sha256",
      Buffer.from(`${h}.${p}`, "utf8"),
      { key: verifyPubKey, dsaEncoding: "ieee-p1363" },
      fromBase64Url(sigB64),
    );
    expect(verified).toBe(true);

    // Create mock browser ECDH subscription
    const uaEcdh = crypto.createECDH("prime256v1");
    uaEcdh.generateKeys();
    const uaPub = uaEcdh.getPublicKey(undefined, "uncompressed");
    const authSecret = crypto.randomBytes(16);

    const subscription = {
      endpoint: "https://push.example/test",
      keys: {
        p256dh: toBase64Url(uaPub),
        auth: toBase64Url(authSecret),
      },
    };
    const msg = JSON.stringify({ title: "台鐵有票", body: "車次 123 有對號座" });
    const encrypted = encryptWebPushPayload(subscription, msg);
    const decrypted = decryptAes128Gcm(uaEcdh, uaPub, authSecret, encrypted);
    expect(decrypted).toBe(msg);
  });
});

describe("background watcher HTTP server", () => {
  const cleanups = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn();
    }
  });

  it("subscribes Web Push, enforces /commons check, and delivers encrypted push on available seat", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tra-bg-test-"));
    const stateFile = path.join(tmpDir, "state.json");
    const pushRequests = [];
    const traRequests = [];

    const tomorrowStr = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Taipei",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(Date.now() + 24 * 60 * 60 * 1000));

    const mockFetch = async (url, init) => {
      if (String(url).startsWith("https://push.example/")) {
        pushRequests.push({
          url,
          headers: init.headers,
          body: Buffer.from(init.body),
        });
        return new Response("", { status: 201 });
      }

      traRequests.push(String(url));
      if (String(url).endsWith("/commons")) {
        return new Response(
          JSON.stringify({
            status: 0,
            data: { bookTktMinDays: [0], bookTktMaxDays: [28], nonReservedSeatDates: [] },
          }),
          { status: 200 },
        );
      }
      if (String(url).includes("/pts131/qryseat/")) {
        return new Response(
          JSON.stringify({
            status: 0,
            data: [
              {
                trainNo: "123",
                startTime: `${tomorrowStr} 08:00`,
                arriveTime: `${tomorrowStr} 12:00`,
                adultTktPrice: 800,
                isHaveSeat: true,
                hasStand: false,
                collegeStudentTKt: true,
                collegeStudentTktDis: 0.75,
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status: 0, data: [] }), { status: 200 });
    };

    const instance = createBgWatcherServer({
      stateFile,
      disableTicker: true,
      fetchImpl: mockFetch,
    });
    await new Promise((resolve) => instance.server.listen(0, "127.0.0.1", resolve));
    const addr = instance.server.address();
    const base = `http://127.0.0.1:${addr.port}`;

    cleanups.push(async () => {
      await instance.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    // 1. Fetch VAPID public key & sw.js
    const vapidResp = await fetch(`${base}/api/bg/vapid-public-key`);
    expect(vapidResp.status).toBe(200);
    const { publicKey } = await vapidResp.json();
    expect(publicKey.length).toBeGreaterThan(20);

    const swResp = await fetch(`${base}/sw.js`);
    expect(swResp.status).toBe(200);
    expect(swResp.headers.get("cache-control")).toContain("no-store");
    expect(await swResp.text()).toContain("showNotification");

    const htmlResp = await fetch(`${base}/`);
    expect(htmlResp.status).toBe(200);
    expect(htmlResp.headers.get("cache-control")).toContain("no-store");

    // 2. Register Web Push subscription
    const uaEcdh = crypto.createECDH("prime256v1");
    uaEcdh.generateKeys();
    const uaPub = uaEcdh.getPublicKey(undefined, "uncompressed");
    const authSecret = crypto.randomBytes(16);

    const subResp = await fetch(`${base}/api/bg/subscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint: "https://push.example/device-1",
        keys: { p256dh: toBase64Url(uaPub), auth: toBase64Url(authSecret) },
      }),
    });
    expect(subResp.status).toBe(200);

    // 3. Out-of-window date must stop at /commons without calling qryseat
    const badTaskResp = await fetch(`${base}/api/bg/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fromStation: "1000",
        toStation: "4400",
        date: "2099-01-15",
      }),
    });
    expect(badTaskResp.status).toBe(201);
    const badBody = await badTaskResp.json();
    expect(badBody.task.status).toBe("blocked");
    expect(traRequests.some((u) => u.includes("qryseat"))).toBe(false);

    // 4. Open date matches seat -> sends encrypted Web Push readable by UA subscription
    traRequests.length = 0;
    const goodTaskResp = await fetch(`${base}/api/bg/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fromStation: "1000",
        toStation: "4400",
        date: tomorrowStr,
        trainNos: ["123"],
      }),
    });
    expect(goodTaskResp.status).toBe(201);
    const goodBody = await goodTaskResp.json();
    expect(goodBody.task.status).toBe("found");
    expect(traRequests.some((u) => u.endsWith("/commons"))).toBe(true);
    expect(traRequests.some((u) => u.endsWith("/pts131/qryseat/trnno"))).toBe(true);
    expect(pushRequests).toHaveLength(1);
    expect(pushRequests[0].headers["Content-Encoding"]).toBe("aes128gcm");

    const pushedJson = JSON.parse(
      decryptAes128Gcm(uaEcdh, uaPub, authSecret, pushRequests[0].body),
    );
    expect(pushedJson.title).toContain("台鐵有票通知");
    expect(pushedJson.body).toContain("車次 123");
    expect(pushedJson.body).toContain("大學生75折");
  });

  it("supports admin overview, minimum interval enforcement, existing task overview, and logs", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tra-admin-"));
    const stateFile = path.join(tmpDir, "watcher-state.json");

    const mockFetch = async (url) => {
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
    };

    const instance = createBgWatcherServer({
      stateFile,
      disableTicker: true,
      adminPassword: "secret-admin-password",
      fetchImpl: mockFetch,
    });
    await new Promise((resolve) => instance.server.listen(0, "127.0.0.1", resolve));
    const addr = instance.server.address();
    const base = `http://127.0.0.1:${addr.port}`;

    cleanups.push(async () => {
      await instance.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const tomorrowStr = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Taipei",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(Date.now() + 24 * 60 * 60 * 1000));

    // Create an initial task with 10s interval under default 5s limit
    const initialResp = await fetch(`${base}/api/bg/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fromStation: "1000",
        toStation: "4400",
        date: tomorrowStr,
        intervalSec: 10,
      }),
    });
    expect(initialResp.status).toBe(201);

    // Admin overview rejects missing/wrong password and succeeds with valid password
    const unauthResp = await fetch(`${base}/api/admin/overview`);
    expect(unauthResp.status).toBe(401);

    const loginResp = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "secret-admin-password" }),
    });
    expect(loginResp.status).toBe(200);

    // Raise minimum interval to 25s -> clamps existing 10s task to 25s
    const configResp = await fetch(`${base}/api/admin/config`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-admin-password": "secret-admin-password",
      },
      body: JSON.stringify({ minWatchIntervalSec: 25 }),
    });
    expect(configResp.status).toBe(200);
    const configBody = await configResp.json();
    expect(configBody.minWatchIntervalSec).toBe(25);
    expect(configBody.adjustedTasks).toBe(1);
    expect(configBody.tasks[0].intervalSec).toBe(25);

    // Creating a new task with 15s (< 25s) must be rejected with 400
    const rejectedResp = await fetch(`${base}/api/bg/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fromStation: "1000",
        toStation: "4400",
        date: tomorrowStr,
        intervalSec: 15,
      }),
    });
    expect(rejectedResp.status).toBe(400);
    const rejectedJson = await rejectedResp.json();
    expect(rejectedJson.minWatchIntervalSec).toBe(25);

    // Overview returns current tasks, updated minWatchIntervalSec, and audit logs
    const overviewResp = await fetch(`${base}/api/admin/overview`, {
      headers: { "x-admin-password": "secret-admin-password" },
    });
    expect(overviewResp.status).toBe(200);
    const overview = await overviewResp.json();
    expect(overview.minWatchIntervalSec).toBe(25);
    expect(overview.tasks).toHaveLength(1);
    expect(overview.logs.some((l) => l.text.includes("25 秒"))).toBe(true);

    // Clear logs records a single cleared audit entry
    const clearResp = await fetch(`${base}/api/admin/logs/clear`, {
      method: "POST",
      headers: { "x-admin-password": "secret-admin-password" },
    });
    expect(clearResp.status).toBe(200);
    const clearBody = await clearResp.json();
    expect(clearBody.logs).toHaveLength(1);
    expect(clearBody.logs[0].taskId).toBe("admin");
  });

  it("removes watch tasks 3 minutes before train departure", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tra-expiry-"));
    const stateFile = path.join(tmpDir, "watcher-state.json");

    const nowMs = Date.now();
    const fmt = (ms) => {
      const parts = {};
      for (const p of new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Taipei",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).formatToParts(new Date(ms))) {
        if (p.type !== "literal") parts[p.type] = p.value;
      }
      const hh = Number(parts.hour) === 24 ? "00" : parts.hour;
      return {
        date: `${parts.year}-${parts.month}-${parts.day}`,
        hhmm: `${hh}:${parts.minute}`,
      };
    };

    const todayInfo = fmt(nowMs);
    const soonDep = fmt(nowMs + 2 * 60 * 1000); // 2 minutes from now (< 3 min cutoff)
    const laterDep = fmt(nowMs + 20 * 60 * 1000);

    const mockFetch = async (url) => {
      if (String(url).endsWith("/commons")) {
        return new Response(
          JSON.stringify({
            status: 0,
            data: { bookTktMinDays: [0], bookTktMaxDays: [28], nonReservedSeatDates: [] },
          }),
          { status: 200 },
        );
      }
      if (String(url).endsWith("/pts133/queryByNomalNew")) {
        return new Response(
          JSON.stringify({
            status: 0,
            data: [
              {
                trainNo: "123",
                tripStartDepTime: `${soonDep.date} ${soonDep.hhmm}:00`,
                ptrTrainResults: [{ trainNo: "123" }],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status: 0, data: [] }), { status: 200 });
    };

    const instance = createBgWatcherServer({
      stateFile,
      disableTicker: true,
      fetchImpl: mockFetch,
    });
    await new Promise((resolve) => instance.server.listen(0, "127.0.0.1", resolve));
    const addr = instance.server.address();
    const base = `http://127.0.0.1:${addr.port}`;

    cleanups.push(async () => {
      await instance.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    // Rejects creating a task whose end window is already within 3 minutes
    const tooLateResp = await fetch(`${base}/api/bg/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fromStation: "1000",
        toStation: "4400",
        date: soonDep.date,
        startTime: "00:00",
        endTime: soonDep.hhmm,
        runImmediately: false,
      }),
    });
    expect(tooLateResp.status).toBe(400);

    // Specific train departing in ~2 min gets resolved from timetable and auto-removed
    const trainResp = await fetch(`${base}/api/bg/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fromStation: "1000",
        toStation: "4400",
        date: soonDep.date,
        startTime: "00:00",
        endTime: "23:59",
        trainNos: ["123"],
      }),
    });
    expect(trainResp.status).toBe(201);
    const trainJson = await trainResp.json();
    expect(trainJson.removed).toBe(true);

    // Future task kept while >3 min away, then removed by pruneExpiredTasks within 3 min
    const keepResp = await fetch(`${base}/api/bg/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fromStation: "1000",
        toStation: "4400",
        date: todayInfo.date,
        startTime: "00:00",
        endTime: "23:59",
        resolvedDepartureAtMs: nowMs + 10 * 60 * 1000,
        runImmediately: false,
      }),
    });
    expect(keepResp.status).toBe(201);
    expect(instance.state.tasks).toHaveLength(1);

    // Advance simulated clock to 2 min before departure -> pruneExpiredTasks removes it
    const pruned = instance.pruneExpiredTasks(new Date(nowMs + 8 * 60 * 1000));
    expect(pruned).toBe(1);
    expect(instance.state.tasks).toHaveLength(0);
    expect(instance.state.logs.some((l) => l.text.includes("發車前 3 分鐘自動移除"))).toBe(true);

    // Keep reference to laterDep unused warning free
    expect(laterDep.hhmm.length).toBe(5);
  });

  it("auto-generates mandatory admin password and isolates client tasks and logs", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tra-isolation-"));
    const stateFile = path.join(tmpDir, "watcher-state.json");

    const instance = createBgWatcherServer({
      stateFile,
      disableTicker: true,
      fetchImpl: async (url) => {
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
      },
    });
    await new Promise((resolve) => instance.server.listen(0, "127.0.0.1", resolve));
    const addr = instance.server.address();
    const base = `http://127.0.0.1:${addr.port}`;

    cleanups.push(async () => {
      await instance.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    // Server auto-generated a non-empty password and hides admin endpoints without it
    expect(instance.adminPassword.length).toBeGreaterThanOrEqual(8);
    expect((await fetch(`${base}/api/admin/overview`)).status).toBe(401);

    // /api/bg/settings must never leak adminPassword
    const settingsResp = await (await fetch(`${base}/api/bg/settings`)).json();
    expect(JSON.stringify(settingsResp)).not.toContain(instance.adminPassword);

    const tomorrowStr = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Taipei",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(Date.now() + 24 * 60 * 60 * 1000));

    // Client A creates a task
    const createA = await fetch(`${base}/api/bg/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-client-id": "client-a" },
      body: JSON.stringify({
        fromStation: "1000",
        toStation: "4400",
        date: tomorrowStr,
        runImmediately: false,
      }),
    });
    expect(createA.status).toBe(201);
    const { task: taskA } = await createA.json();

    // Admin sets min interval to create an admin log entry
    await fetch(`${base}/api/admin/config`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-admin-password": instance.adminPassword,
      },
      body: JSON.stringify({ minWatchIntervalSec: 20 }),
    });

    // Client B cannot see Client A's task, logs, or admin logs, and cannot delete task A
    const listB = await (
      await fetch(`${base}/api/bg/tasks`, { headers: { "x-client-id": "client-b" } })
    ).json();
    expect(listB.tasks).toEqual([]);
    expect(listB.logs).toEqual([]);

    const delByB = await fetch(`${base}/api/bg/tasks/${taskA.id}`, {
      method: "DELETE",
      headers: { "x-client-id": "client-b" },
    });
    expect(delByB.status).toBe(404);

    // Authenticated Admin sees everything and can delete Client A's task
    const adminOverview = await (
      await fetch(`${base}/api/admin/overview`, {
        headers: { "x-admin-password": instance.adminPassword },
      })
    ).json();
    expect(adminOverview.tasks).toHaveLength(1);
    expect(adminOverview.logs.some((l) => l.taskId === "admin")).toBe(true);

    const adminDel = await fetch(`${base}/api/admin/tasks/${taskA.id}`, {
      method: "DELETE",
      headers: { "x-admin-password": instance.adminPassword },
    });
    expect(adminDel.status).toBe(200);
  });

  it("splits server watch checks >8h into <=8h API slices and enforces endTime", async () => {
    const { executeServerWatchCheck } = await import("../server/traCore.mjs");
    const tomorrowStr = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Taipei",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(Date.now() + 24 * 60 * 60 * 1000));

    const windows = [];
    const res = await executeServerWatchCheck(
      {
        fromStation: "1000",
        toStation: "4400",
        date: tomorrowStr,
        startTime: "00:00",
        endTime: "18:00",
        trainNos: [],
        ticketCount: 1,
      },
      {
        skipDateCheck: true,
        fetchImpl: async (url, init) => {
          const body = JSON.parse(init.body)[0];
          windows.push({
            start: body.startDateTime.slice(-8, -3),
            end: body.endDateTime.slice(-8, -3),
          });
          if (String(url).includes("/pts131/qryseat/")) {
            if (body.startDateTime.endsWith(" 16:00:00")) {
              return new Response(
                JSON.stringify({
                  status: 0,
                  data: [
                    { trainNo: "145", startTime: `${tomorrowStr} 17:30`, arriveTime: `${tomorrowStr} 21:00`, isHaveSeat: true },
                    { trainNo: "199", startTime: `${tomorrowStr} 19:00`, arriveTime: `${tomorrowStr} 22:30`, isHaveSeat: true },
                  ],
                }),
                { status: 200 },
              );
            }
          }
          return new Response(JSON.stringify({ status: 0, data: [] }), { status: 200 });
        },
      },
    );

    expect(windows).toEqual([
      { start: "00:00", end: "07:59" },
      { start: "08:00", end: "15:59" },
      { start: "16:00", end: "18:00" },
    ]);
    expect(res.outcome).toBe("found");
    expect(res.matched.map((m) => m.trainNo)).toEqual(["145"]);
  });

  it("supports delayed test-push scheduling for closed-tab verification", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tra-test-push-"));
    const stateFile = path.join(tmpDir, "watcher-state.json");
    const delivered = [];

    const instance = createBgWatcherServer({
      stateFile,
      disableTicker: true,
      fetchImpl: async (url, init) => {
        if (String(url).startsWith("https://push.example/")) {
          delivered.push({ url, body: Buffer.from(init.body) });
          return new Response("", { status: 201 });
        }
        return new Response(JSON.stringify({ status: 0, data: [] }), { status: 200 });
      },
    });
    await new Promise((resolve) => instance.server.listen(0, "127.0.0.1", resolve));
    const addr = instance.server.address();
    const base = `http://127.0.0.1:${addr.port}`;

    cleanups.push(async () => {
      await instance.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const uaEcdh = crypto.createECDH("prime256v1");
    uaEcdh.generateKeys();
    const uaPub = uaEcdh.getPublicKey(undefined, "uncompressed");
    const authSecret = crypto.randomBytes(16);

    await fetch(`${base}/api/bg/subscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint: "https://push.example/delayed-test",
        keys: { p256dh: toBase64Url(uaPub), auth: toBase64Url(authSecret) },
      }),
    });

    const resp = await fetch(`${base}/api/bg/test-push`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ delaySec: 0.05 }),
    });
    expect(resp.status).toBe(200);
    const json = await resp.json();
    expect(json.ok).toBe(true);
    expect(json.scheduled).toBe(true);
    expect(delivered).toHaveLength(0);

    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(delivered).toHaveLength(1);
    const decrypted = JSON.parse(
      decryptAes128Gcm(uaEcdh, uaPub, authSecret, delivered[0].body),
    );
    expect(decrypted.title).toContain("後台測試推播");
  });
});
