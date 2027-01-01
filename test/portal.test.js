// End-to-end test of the portal API against an in-memory Postgres (PGlite).
// Run: npm test   (needs ../genesis-501c3 seed.sql path in SEED or the default below)
import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import assert from "node:assert/strict";
import { setQuery } from "../api/_lib.js";
import request from "../api/auth/request.js";
import verify from "../api/auth/verify.js";
import logout from "../api/auth/logout.js";
import data from "../api/data.js";
import write from "../api/write.js";

const SEED = process.env.SEED || `${process.env.HOME}/work/projects/genesis-501c3/02_governance/org/seed.sql`;
const pg = new PGlite();
await pg.exec(fs.readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
await pg.exec(fs.readFileSync(SEED, "utf8"));
await pg.exec(`update people set email = 'ben@test' where id = 'hoffer_b';
               update people set email = 'jett@test', access_level = 'volunteer' where id = 'elin_j';`);
setQuery(async (t, p) => (await pg.query(t, p)).rows);

function call(handler, { method = "GET", body, query, cookie } = {}) {
  return new Promise((resolve) => {
    const res = { code: 200, headers: {},
      status(c) { this.code = c; return this; },
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      writeHead(c, h) { this.code = c; Object.assign(this.headers, Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]))); },
      json(b) { resolve({ ...this, body: b }); }, send(b) { resolve({ ...this, body: b }); }, end() { resolve(this); } };
    handler({ method, body, query: query || {}, headers: { host: "localhost", cookie: cookie || "" } }, res);
  });
}
async function signIn(email) {
  const r = await call(request, { method: "POST", body: { email } });
  const t = new URL(r.body.devLink).searchParams.get("t");
  const v = await call(verify, { query: { t } });
  assert.equal(v.headers.location, "/admin");
  const again = await call(verify, { query: { t } });
  assert.equal(again.headers.location, "/admin?login=expired", "link works once");
  return v.headers["set-cookie"].split(";")[0];
}

// unknown emails get the same answer and no link
const unknown = await call(request, { method: "POST", body: { email: "nobody@test" } });
assert.deepEqual(unknown.body, { ok: true });
assert.equal((await call(data)).code, 401);

const ben = await signIn("ben@test"), jett = await signIn("jett@test");
const d = (await call(data, { cookie: ben })).body;
assert.equal(d.me.access_level, "admin");
assert.ok(d.tables.people.length >= 12 && d.tables.projects.length >= 16);
assert.equal((await call(data, { cookie: jett })).body.tables.people.find((p) => p.id === "hoffer_b").email, null, "emails hidden from non-admins");

const w = (cookie, body) => call(write, { method: "POST", cookie, body });
// volunteers propose, don't create
assert.equal((await w(jett, { table: "projects", op: "insert", row: { name: "X", status: "idea" } })).code, 403);
const prop = await w(jett, { table: "projects", op: "insert", row: { name: "Jett idea", status: "proposed" } });
assert.equal(prop.code, 200);
assert.equal((await w(jett, { table: "projects", op: "update", id: prop.body.id, patch: { status: "idea" } })).code, 403);
assert.equal((await w(ben, { table: "projects", op: "update", id: prop.body.id, patch: { status: "idea" } })).body.status, "idea");
// tasks: admin creates; assignee may change status only
assert.equal((await w(jett, { table: "tasks", op: "insert", row: { project_id: prop.body.id, description: "t" } })).code, 403);
const task = (await w(ben, { table: "tasks", op: "insert", row: { project_id: prop.body.id, description: "Fix footer", assignee_id: "elin_j" } })).body;
const upd = await w(jett, { table: "tasks", op: "update", id: task.id, patch: { status: "done", description: "hacked" } });
assert.equal(upd.body.status, "done"); assert.equal(upd.body.description, "Fix footer");
// messages: sender forced, private, recipient marks read
const msg = (await w(ben, { table: "messages", op: "insert", row: { recipient_id: "elin_j", body: "hi", sender_id: "elin_j" } })).body;
assert.equal(msg.sender_id, "hoffer_b");
assert.equal((await w(ben, { table: "messages", op: "update", id: msg.id, patch: { read_at: "x" } })).code, 403);
assert.ok((await w(jett, { table: "messages", op: "update", id: msg.id, patch: { read_at: "x" } })).body.read_at);
// documents: only blob URLs, never returned
assert.equal((await w(jett, { table: "documents", op: "insert", row: { title: "t", storage_path: "https://evil.example/x" } })).code, 403);
const doc = await w(jett, { table: "documents", op: "insert", row: { title: "COI form", storage_path: "https://abc123.public.blob.vercel-storage.com/coi-x.pdf", status: "to_sign" } });
assert.equal(doc.code, 200); assert.equal(doc.body.storage_path, undefined);
assert.ok(!JSON.stringify((await call(data, { cookie: ben })).body).includes("blob.vercel-storage"));
// unknown tables / columns
assert.equal((await w(ben, { table: "sessions", op: "insert", row: {} })).code, 400);
const sneaky = (await w(ben, { table: "announcements", op: "insert", row: { title: "Hi", author_id: "elin_j", "id; drop table people": 1 } })).body;
assert.equal(sneaky.author_id, "hoffer_b");
// logout kills the session
await call(logout, { method: "POST", cookie: jett });
assert.equal((await call(data, { cookie: jett })).code, 401);
console.log("portal API: all checks passed");
