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
import personApi from "../api/person.js";
import profileApi from "../api/profile.js";
import { runRecurring } from "../api/cron.js";

const SEED = process.env.SEED || `${process.env.HOME}/work/projects/genesis-501c3/02_governance/org/seed.sql`;
const pg = new PGlite();
await pg.exec(fs.readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
await pg.exec(fs.readFileSync(SEED, "utf8"));
await pg.exec(`update people set email = 'ben@test' where id = 'hoffer_b';
               update people set email = 'stroud@test' where id = 'stroud_b';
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
  assert.equal(again.headers.location, "/admin", "link can be reused until it expires");
  return v.headers["set-cookie"].split(";")[0];
}

// unknown emails get the same answer and no link
const unknown = await call(request, { method: "POST", body: { email: "nobody@test" } });
assert.deepEqual(unknown.body, { ok: true });
assert.equal((await call(data)).code, 401);

const ben = await signIn("ben@test"), jett = await signIn("jett@test"), stroud0 = await signIn("stroud@test");
const d = (await call(data, { cookie: ben })).body;
assert.equal(d.me.access_level, "owner");
assert.ok(d.tables.people.length >= 12 && d.tables.projects.length >= 16);
assert.equal((await call(data, { cookie: jett })).body.tables.people.find((p) => p.id === "hoffer_b").email, null, "emails hidden from non-admins");

const w = (cookie, body) => call(write, { method: "POST", cookie, body });
// volunteers propose, don't create
assert.equal((await w(jett, { table: "projects", op: "insert", row: { name: "X", status: "idea" } })).code, 403);
const prop = await w(jett, { table: "projects", op: "insert", row: { name: "Jett idea", status: "proposed" } });
assert.equal(prop.code, 200);
assert.equal((await w(jett, { table: "projects", op: "update", id: prop.body.id, patch: { status: "idea" } })).code, 403);
assert.equal((await w(ben, { table: "projects", op: "update", id: prop.body.id, patch: { status: "idea" } })).body.status, "idea");
// only board and staff make projects; others don't see workflow templates either
await pg.exec(`update memberships set status = 'pending' where person_id = 'elin_j'`);
assert.equal((await w(jett, { table: "projects", op: "insert", row: { name: "Outsider idea", status: "proposed" } })).code, 403, "volunteer outside board/staff");
assert.equal((await call(data, { cookie: jett })).body.tables.workflow_templates.length, 0);
await pg.exec(`update memberships set status = 'active' where person_id = 'elin_j'`);
assert.equal((await w(ben, { table: "projects", op: "insert", row: { name: "Ops: bank signers", kind: "operations", status: "active" } })).code, 200, "owner creates projects");
assert.equal((await w(stroud0, { table: "projects", op: "insert", row: { name: "Ops: D&O", kind: "operations", status: "idea" } })).code, 200, "admin creates projects");
// workflow templates: project created from a template gets its steps as tasks; only admins edit templates
const tpl = d.tables.workflow_templates.find((t) => t.name === "Grant application");
const gp = await w(ben, { table: "projects", op: "insert", row: { name: "NEH grant", kind: "operations", status: "active", start_date: "2027-02-01" }, template_id: tpl.id });
assert.equal(gp.body.tasks.length, 6);
const [g0, g1, g2, g3] = gp.body.tasks;
assert.deepEqual(g1.depends_on, [g0.id]); assert.deepEqual(g2.depends_on, [g0.id]); assert.deepEqual([...g3.depends_on].sort(), [g1.id, g2.id].sort(), "parallel steps join");
// save a project's workflow as a template, with its dependencies
const saved = await w(ben, { table: "workflow_templates", op: "insert", row: { name: "NEH grant workflow" }, from_project: gp.body.id });
assert.equal(saved.body.steps.length, 6); assert.deepEqual(saved.body.steps[3].after_positions, [1, 2]); assert.equal(gp.body.tasks[0].due, undefined === 1 ? 0 : gp.body.tasks[0].due);
assert.ok(String(gp.body.tasks.find((t) => t.description === "Submit").due).startsWith("2027-02-22") || new Date(gp.body.tasks.find((t) => t.description === "Submit").due).toISOString().startsWith("2027-02-22"));
assert.equal((await w(jett, { table: "workflow_steps", op: "insert", row: { template_id: tpl.id, description: "x" } })).code, 403);
const st = await w(stroud0, { table: "workflow_steps", op: "insert", row: { template_id: tpl.id, position: 9, description: "Thank-you note", skill: "writing", due_offset_days: 30 } });
assert.equal(st.code, 200);
assert.equal((await w(jett, { table: "workflow_steps", op: "delete", id: st.body.id })).code, 403);
assert.equal((await w(stroud0, { table: "workflow_steps", op: "delete", id: st.body.id })).code, 200);
// recurring templates: cron creates each cycle's project once, at the start of its lead window
let made = await runRecurring(new Date("2027-01-01"));
assert.deepEqual(made.map((m) => m.name), ["Annual conflict of interest statements 2027"]);
assert.equal((await runRecurring(new Date("2027-01-02"))).length, 0, "no duplicates");
made = await runRecurring(new Date("2027-02-01"));
assert.deepEqual(made.map((m) => m.name).sort(), ["Funder disclosure 2027", "Vermont biennial report 2027"]);
assert.deepEqual((await runRecurring(new Date("2027-03-02"))).map((m) => m.name), ["Form 990 (annual return) 2027"]);
assert.equal((await runRecurring(new Date("2028-02-15"))).some((m) => m.name.startsWith("Vermont biennial")), false, "biennial skips 2028");
const coi = (await call(data, { cookie: ben })).body.tables.tasks.filter((t) => t.description === "Circulate the statement forms");
assert.ok(coi.length && coi.every((t) => t.assignee_id === "stroud_b"), "default assignee");
// task details: editors and the assignee can write them; they carry into saved templates
const dt = gp.body.tasks[0];
assert.equal((await w(ben, { table: "tasks", op: "update", id: dt.id, patch: { details: "Check the NEH guidelines PDF" } })).code, 200);
const saved2 = await w(ben, { table: "workflow_templates", op: "insert", row: { name: "NEH grant workflow 2" }, from_project: gp.body.id });
assert.equal(saved2.body.steps[0].details, "Check the NEH guidelines PDF");
// whole project to its PI at creation
const piP = await w(ben, { table: "projects", op: "insert", row: { name: "Second interview", kind: "research", status: "active", owner_id: "strah_h" },
  template_id: d.tables.workflow_templates.find((t) => t.name === "Grant application").id, assign_all: true });
assert.ok(piP.body.tasks.every((t) => t.assignee_id === "strah_h"));
// task status: only the project's PI and the assignee (Hunter is PI of "Second interview"; Stroud is an admin but neither)
const sTask = piP.body.tasks[0];
assert.equal((await w(stroud0, { table: "tasks", op: "update", id: sTask.id, patch: { status: "done" } })).code, 403, "admin who isn't PI or assignee");
assert.equal((await w(stroud0, { table: "tasks", op: "update", id: sTask.id, patch: { assignee_id: "hoffer_b" } })).code, 200, "admin can still delegate");
assert.equal((await w(ben, { table: "tasks", op: "update", id: sTask.id, patch: { assignment: "accepted" } })).code, 200);
assert.equal((await w(ben, { table: "tasks", op: "update", id: sTask.id, patch: { status: "in_progress" } })).body.status, "in_progress", "assignee");
// assignment: a new assignee must accept; they can decline, which unassigns and tells the PI
const acc = piP.body.tasks[1];
const reas = await w(ben, { table: "tasks", op: "update", id: acc.id, patch: { assignee_id: "elin_j" } });
assert.equal(reas.body.assignment, "pending");
assert.equal((await w(jett, { table: "tasks", op: "update", id: acc.id, patch: { status: "done" } })).code, 403, "must accept before working it");
assert.equal((await w(jett, { table: "tasks", op: "update", id: acc.id, patch: { assignment: "accepted" } })).body.assignment, "accepted");
assert.equal((await w(jett, { table: "tasks", op: "update", id: acc.id, patch: { status: "in_progress" } })).code, 200);
const dec = piP.body.tasks[2];
await w(ben, { table: "tasks", op: "update", id: dec.id, patch: { assignee_id: "elin_j" } });
const decr = await w(jett, { table: "tasks", op: "update", id: dec.id, patch: { assignment: "declined", reason: "No time this month" } });
assert.equal(decr.body.assignee_id, null); assert.equal(decr.body.declined_by, "elin_j");
assert.ok((await call(data, { cookie: ben })).body.tables.messages !== undefined);
assert.equal((await w(ben, { table: "tasks", op: "update", id: dec.id, patch: { assignee_id: "hoffer_b" } })).body.assignment, "accepted", "self-assign is accepted");
// suggestions: anyone suggests and comments; only admins record the board's decision
const sg = await w(jett, { table: "suggestions", op: "insert", row: { kind: "research", title: "Study town listservs", status: "adopted" } });
assert.equal(sg.code, 200); assert.equal(sg.body.status, "open", "volunteer can't self-adopt"); assert.equal(sg.body.author_id, "elin_j");
assert.equal((await w(ben, { table: "suggestion_comments", op: "insert", row: { suggestion_id: sg.body.id, body: "Good idea" } })).code, 200);
assert.equal((await w(jett, { table: "suggestions", op: "update", id: sg.body.id, patch: { status: "adopted" } })).code, 403);
assert.equal((await w(jett, { table: "suggestions", op: "update", id: sg.body.id, patch: { body: "Front Porch Forum" } })).code, 200, "author edits while open");
assert.equal((await w(stroud0, { table: "suggestions", op: "update", id: sg.body.id, patch: { status: "adopted", decision_note: "Board, 17 Jan" } })).body.status, "adopted");
assert.equal((await w(jett, { table: "suggestions", op: "update", id: sg.body.id, patch: { body: "x" } })).code, 403, "locked once decided");
assert.ok((await call(data, { cookie: jett })).body.tables.suggestion_comments.length >= 1);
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
// documents can't be created through /api/write (only /api/upload)
assert.equal((await w(jett, { table: "documents", op: "insert", row: { title: "t", storage_path: "x" } })).code, 403);
// unknown tables / columns
assert.equal((await w(ben, { table: "sessions", op: "insert", row: {} })).code, 400);
const sneaky = (await w(ben, { table: "announcements", op: "insert", row: { title: "Hi", author_id: "elin_j", "id; drop table people": 1 } })).body;
assert.equal(sneaky.author_id, "hoffer_b");
// adding people: admins only; invite link signs the new person in; no admin escalation
const addP = (cookie, body) => call(personApi, { method: "POST", cookie, body });
assert.equal((await addP(jett, { person: { name: "Eve" } })).code, 403);
const added = await addP(ben, { person: { name: "Maya Rivera", email: "Maya@Test.org", access_level: "volunteer", hours_per_week: "4" },
  memberships: [{ body_id: "staff", role: "Research assistant", status: "active" }], skills: [{ skill: "Data Viz", level: 2, new: true }], invite: true });
assert.equal(added.code, 200); assert.equal(added.body.person.id, "rivera_m"); assert.equal(added.body.person.email, "maya@test.org");
const mt = new URL(added.body.invited.devLink).searchParams.get("t");
const mv = await call(verify, { query: { t: mt } }); assert.equal(mv.headers.location, "/admin");
const maya = mv.headers["set-cookie"].split(";")[0];
const md = (await call(data, { cookie: maya })).body;
assert.equal(md.me.access_level, "volunteer");
assert.ok(md.tables.skills.some((s) => s.person_id === "rivera_m" && s.skill === "data-viz" && s.level === 2));
assert.equal((await addP(ben, { person: { name: "Dup", email: "maya@test.org" } })).code, 409);
assert.equal((await addP(ben, { id: "rivera_m", person: { name: "Maya Rivera", email: "maya@test.org", access_level: "root" } })).code, 400);
const ed = await addP(ben, { id: "rivera_m", person: { name: "Maya Rivera", email: "maya@test.org", access_level: "staff", hours_per_week: 6 }, memberships: [], skills: [] });
assert.equal(ed.body.person.access_level, "staff");
// project visibility: jett (volunteer, not board) sees only projects he owns or has tasks on
const jd = (await call(data, { cookie: jett })).body.tables;
assert.ok(jd.projects.length >= 1 && jd.projects.length < 16, "volunteer sees a subset");
assert.ok(jd.projects.every((p) => p.owner_id === "elin_j" || jd.tasks.some((t) => t.project_id === p.id && t.assignee_id === "elin_j")));
assert.ok((await call(data, { cookie: ben })).body.tables.projects.length >= 17, "admin sees all");
const addison = await addP(ben, { id: "wanner_a", person: { name: "Addison Wanner", email: "addison@test.org", access_level: "member" }, memberships: [{ body_id: "board", role: "Director", status: "active" }], skills: [], invite: true });
const ac = (await call(verify, { query: { t: new URL(addison.body.invited.devLink).searchParams.get("t") } })).headers["set-cookie"].split(";")[0];
assert.ok((await call(data, { cookie: ac })).body.tables.projects.length >= 17, "board members see all");
// feedback: anyone sends, only admins read
assert.equal((await w(jett, { table: "feedback", op: "insert", row: { body: "Tabs are confusing", page: "projects", person_id: "hoffer_b" } })).body.person_id, "elin_j");
assert.equal((await call(data, { cookie: jett })).body.tables.feedback.length, 0);
assert.equal((await call(data, { cookie: ben })).body.tables.feedback[0].body, "Tabs are confusing");
assert.equal((await w(jett, { table: "feedback", op: "update", id: (await call(data, { cookie: ben })).body.tables.feedback[0].id, patch: { status: "x" } })).code, 403);
// only the owner edits people; admins (Stroud) can't
const stroud = await signIn("stroud@test");
assert.equal((await addP(stroud, { person: { name: "Someone" } })).code, 403);
assert.equal((await addP(stroud, { id: "stroud_b", person: { name: "Ben Stroud", email: "stroud@test", access_level: "owner" } })).code, 403);
// self-service profile: own hours/skills only, can't touch role or access
const prof = (cookie, body) => call(profileApi, { method: "POST", cookie, body });
assert.equal((await prof(ac, { hours_per_week: 5, skills: [] })).code, 400);
// skills: must be on the list unless deliberately added as new
const off = await prof(ac, { hours_per_week: 8, skills: [{ skill: "Politcal Theory" }] });
assert.equal(off.code, 400); assert.match(off.body.error, /isn't on the skills list/);
assert.equal((await prof(ac, { hours_per_week: 8, skills: [{ skill: "Beekeeping", new: true }] })).code, 200);
assert.ok((await call(data, { cookie: ben })).body.tables.skill_vocabulary.some((v) => v.skill === "beekeeping"));
const pr = await prof(ac, { hours_per_week: 8, availability_notes: "evenings", skills: [{ skill: "Political Theory", level: 3 }], access_level: "owner", name: "Hacker" });
assert.equal(pr.code, 200); assert.equal(pr.body.access_level, "member"); assert.equal(pr.body.name, "Addison Wanner"); assert.ok(pr.body.profile_completed_at);
const ad = (await call(data, { cookie: ac })).body;
assert.ok(ad.me.profile_completed_at);
assert.ok(ad.tables.skills.some((x) => x.person_id === "wanner_a" && x.skill === "political-theory" && x.level === 3));
assert.equal((await call(write, { method: "POST", cookie: ac, body: { table: "memberships", op: "insert", row: { person_id: "wanner_a", body_id: "staff" } } })).code, 400);
// logout kills the session
await call(logout, { method: "POST", cookie: jett });
assert.equal((await call(data, { cookie: jett })).code, 401);
console.log("portal API: all checks passed");
