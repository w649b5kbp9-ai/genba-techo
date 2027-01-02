// 現場手帳のサーバー保存API（復旧コード方式）
// - アカウント登録なし。復旧コード（16文字・約80bit）がそのまま鍵になる。
// - サーバーにはコードそのものではなく SHA-256 ハッシュだけを保存する。
// - コードを失くすと復旧できない（メール等を預からないため）。
// - 本番Workerとテスト環境Workerの両方から使う（テストは別D1）。

const GROUPS = new Set(["comiqon"]);
const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford Base32（I/L/O/Uなし）の32文字
const MAX_DATA_BYTES = 600 * 1024;

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function normalizeCode(raw) {
  // 手入力の読み違い（O→0、I/L→1）を吸収する。旧形式コード（U入り）も受け付ける。
  const code = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "")
    .replace(/O/g, "0").replace(/[IL]/g, "1");
  if (code.length !== 16) return null;
  for (const ch of code) if (!CODE_ALPHABET.includes(ch) && ch !== "U") return null;
  return code;
}

function generateCode() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  // 32文字アルファベットなので下位5bitで偏りなく引ける
  return [...bytes].map((b) => CODE_ALPHABET[b & 31]).join("");
}

function formatCode(code) {
  return code.replace(/(.{4})(?=.)/g, "$1-");
}

function validBookData(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  if (!data.profile || typeof data.profile !== "object" || Array.isArray(data.profile)) return false;
  if (data.profile.name !== undefined && typeof data.profile.name !== "string") return false;
  if (data.profile.oshi !== undefined && !Array.isArray(data.profile.oshi)) return false;
  if (!data.records || typeof data.records !== "object" || Array.isArray(data.records)) return false;
  if (!Array.isArray(data.manualEvents) || data.manualEvents.length > 1000) return false;
  const recordIds = Object.keys(data.records);
  if (recordIds.length > 5000) return false;
  for (const id of recordIds) {
    const r = data.records[id];
    if (!r || typeof r !== "object" || Array.isArray(r)) return false;
    for (const field of ["cheki", "chekiUnsigned"]) {
      if (r[field] !== undefined) {
        if (!r[field] || typeof r[field] !== "object" || Array.isArray(r[field])) return false;
        for (const k of Object.keys(r[field])) {
          const n = r[field][k];
          if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 999) return false;
        }
      }
    }
    if (r.ticket !== undefined && r.ticket !== null &&
        (typeof r.ticket !== "number" || !Number.isFinite(r.ticket) || r.ticket < 0 || r.ticket > 10000000)) return false;
    if (r.memo !== undefined && (typeof r.memo !== "string" || r.memo.length > 5000)) return false;
    if (r.ticketKindName !== undefined && r.ticketKindName !== null &&
        (typeof r.ticketKindName !== "string" || r.ticketKindName.length > 60)) return false;
  }
  const seenManual = new Set();
  for (const e of data.manualEvents) {
    if (!e || typeof e !== "object" || Array.isArray(e)) return false;
    if (typeof e.id !== "string" || !e.id || seenManual.has(e.id)) return false;
    seenManual.add(e.id);
    if (typeof e.title !== "string" || !e.title || e.title.length > 300) return false;
    if (typeof e.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(e.date)) return false;
    const dt = new Date(e.date + "T00:00:00Z");
    if (Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== e.date) return false;
    if (e.venue !== undefined && typeof e.venue !== "string") return false;
  }
  return true;
}

async function readJsonBody(request) {
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_DATA_BYTES) return { error: "too_large" };
  try {
    return { body: JSON.parse(text || "{}") };
  } catch {
    return { error: "bad_json" };
  }
}

// 1日あたりの回数制限（コード総当たり・大量作成の抑止）。IPはハッシュ化して数える。
async function rateLimited(env, request, kind, cap) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const bucket = kind + ":" + (await sha256Hex("genba-techo-ip:" + ip)).slice(0, 32);
  const day = new Date().toISOString().slice(0, 10);
  const row = await env.DB.prepare(
    "INSERT INTO rate_limits (bucket, day, count) VALUES (?1, ?2, 1) " +
    "ON CONFLICT(bucket, day) DO UPDATE SET count = count + 1 RETURNING count"
  ).bind(bucket, day).first();
  return row && row.count > cap;
}

async function authCodeHash(request) {
  const header = request.headers.get("authorization") || "";
  const m = header.match(/^Bearer\s+(.+)$/i);
  const code = m ? normalizeCode(m[1]) : null;
  if (!code) return null;
  return sha256Hex("genba-techo-code:" + code);
}

// /api/book/<group>[/create] を処理する。該当しないパスは404 JSONを返す。
export async function handleBookApi(request, env) {
  const url = new URL(request.url);
  // 匿名の利用人数計測（画面には出さない）。ランダムIDのハッシュだけを日別に数える。
  if (url.pathname === "/api/visit") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (!env.DB) return json({ ok: false }, 503);
    try {
      const body = await request.json().catch(() => null);
      const group = body && body.group, vid = body && body.vid;
      if (!GROUPS.has(group) || typeof vid !== "string" || vid.length < 8 || vid.length > 64) {
        return json({ error: "bad_data" }, 400);
      }
      const day = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
      const hash = await sha256Hex("genba-techo-visit:" + group + ":" + vid);
      await env.DB.prepare(
        "CREATE TABLE IF NOT EXISTS visits (day TEXT NOT NULL, group_id TEXT NOT NULL, visitor_hash TEXT NOT NULL, PRIMARY KEY (day, group_id, visitor_hash))"
      ).run();
      await env.DB.prepare(
        "INSERT OR IGNORE INTO visits (day, group_id, visitor_hash) VALUES (?1, ?2, ?3)"
      ).bind(day, group, hash).run();
      return json({ ok: true });
    } catch (e) {
      return json({ ok: false }, 500);
    }
  }
  const m = url.pathname.match(/^\/api\/book\/([a-z0-9-]+)(\/create)?$/);
  if (!m) return json({ error: "not_found" }, 404);
  const group = m[1];
  if (!GROUPS.has(group)) return json({ error: "unknown_group" }, 404);
  if (!env.DB) return json({ error: "storage_unavailable" }, 503);

  // 新規作成：コードを発行して、今の記録をそのまま預かる
  if (m[2] === "/create") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (await rateLimited(env, request, "create", 30)) return json({ error: "rate_limited" }, 429);
    const { body, error } = await readJsonBody(request);
    if (error) return json({ error }, error === "too_large" ? 413 : 400);
    if (!validBookData(body.data)) return json({ error: "bad_data" }, 400);
    const now = Date.now();
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generateCode();
      const hash = await sha256Hex("genba-techo-code:" + code);
      try {
        await env.DB.prepare(
          "INSERT INTO books (code_hash, group_id, data, version, updated_at) VALUES (?1, ?2, ?3, 1, ?4)"
        ).bind(hash, group, JSON.stringify(body.data), now).run();
        return json({ code: formatCode(code), version: 1, updatedAt: now });
      } catch (e) {
        if (!String(e && e.message).includes("UNIQUE")) throw e;
      }
    }
    return json({ error: "create_failed" }, 500);
  }

  const codeHash = await authCodeHash(request);
  if (!codeHash) {
    if (await rateLimited(env, request, "authfail", 100)) return json({ error: "rate_limited" }, 429);
    return json({ error: "bad_code" }, 401);
  }

  if (request.method === "GET") {
    const row = await env.DB.prepare(
      "SELECT data, version, updated_at FROM books WHERE code_hash = ?1 AND group_id = ?2"
    ).bind(codeHash, group).first();
    if (!row) {
      if (await rateLimited(env, request, "authfail", 100)) return json({ error: "rate_limited" }, 429);
      return json({ error: "not_found" }, 404);
    }
    return json({ data: JSON.parse(row.data), version: row.version, updatedAt: row.updated_at });
  }

  if (request.method === "PUT") {
    const { body, error } = await readJsonBody(request);
    if (error) return json({ error }, error === "too_large" ? 413 : 400);
    if (!validBookData(body.data)) return json({ error: "bad_data" }, 400);
    const baseVersion = Number(body.baseVersion);
    if (!Number.isInteger(baseVersion) || baseVersion < 1) return json({ error: "bad_version" }, 400);
    const now = Date.now();
    const res = await env.DB.prepare(
      "UPDATE books SET data = ?1, version = version + 1, updated_at = ?2 " +
      "WHERE code_hash = ?3 AND group_id = ?4 AND version = ?5"
    ).bind(JSON.stringify(body.data), now, codeHash, group, baseVersion).run();
    if (res.meta && res.meta.changes === 1) {
      return json({ version: baseVersion + 1, updatedAt: now });
    }
    // 版が合わない＝別の端末が先に保存した。サーバー側の最新を返して端末側で選ばせる。
    const row = await env.DB.prepare(
      "SELECT data, version, updated_at FROM books WHERE code_hash = ?1 AND group_id = ?2"
    ).bind(codeHash, group).first();
    if (!row) {
      if (await rateLimited(env, request, "authfail", 100)) return json({ error: "rate_limited" }, 429);
      return json({ error: "not_found" }, 404);
    }
    return json(
      { error: "conflict", data: JSON.parse(row.data), version: row.version, updatedAt: row.updated_at },
      409
    );
  }

  if (request.method === "DELETE") {
    const res = await env.DB.prepare(
      "DELETE FROM books WHERE code_hash = ?1 AND group_id = ?2"
    ).bind(codeHash, group).run();
    if (res.meta && res.meta.changes === 1) return json({ ok: true });
    if (await rateLimited(env, request, "authfail", 100)) return json({ error: "rate_limited" }, 429);
    return json({ error: "not_found" }, 404);
  }

  return json({ error: "method_not_allowed" }, 405);
}
