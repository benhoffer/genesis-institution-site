// End-to-end test of the portal API against an in-memory Postgres (PGlite).
// Run: npm test   (needs ../genesis-501c3 seed.sql path in SEED or the default below)
import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import assert from "node:assert/strict";
import { setQuery, outbox } from "../api/_lib.js";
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
// anyone suggests a project (it goes to the board); only admins create one directly
const prop = await w(jett, { table: "projects", op: "insert", row: { name: "Jett idea", kind: "research", status: "active", owner_id: "hoffer_b" } });
assert.equal(prop.code, 200); assert.equal(prop.body.status, "suggested", "non-admin insert is a suggestion"); assert.equal(prop.body.owner_id, "elin_j"); assert.equal(prop.body.created_by, "elin_j");
assert.equal((await w(jett, { table: "projects", op: "insert", row: { name: "Tpl", kind: "research", is_template: true } })).code, 403, "volunteer can't make templates");
assert.equal((await w(jett, { table: "projects", op: "update", id: prop.body.id, patch: { status: "active" } })).code, 403);
assert.equal((await w(jett, { table: "projects", op: "update", id: prop.body.id, patch: { description: "Front Porch Forum" } })).code, 200, "suggester edits while open");
assert.equal((await w(ben, { table: "projects", op: "update", id: prop.body.id, patch: { status: "idea" } })).body.status, "idea");
assert.equal((await w(jett, { table: "projects", op: "update", id: prop.body.id, patch: { description: "x" } })).code, 403, "locked once decided");
// templates go only to board, staff and admins
await pg.exec(`update memberships set status = 'pending' where person_id = 'elin_j'`);
const outsider = (await call(data, { cookie: jett })).body.tables;
assert.equal(outsider.projects.filter((p) => p.is_template).length, 0, "no templates outside board/staff");
await pg.exec(`update memberships set status = 'active' where person_id = 'elin_j'`);
assert.ok(!(await call(data, { cookie: jett })).body.tables.projects.some((p) => p.is_template), "volunteer access doesn't see templates, even on the staff body");
assert.ok((await call(data, { cookie: stroud0 })).body.tables.projects.some((p) => p.is_template), "admins see templates");
assert.equal((await w(ben, { table: "projects", op: "insert", row: { name: "Ops: bank signers", kind: "operations", status: "active" } })).body.status, "active", "owner creates projects");
assert.equal((await w(stroud0, { table: "projects", op: "insert", row: { name: "Ops: D&O", kind: "operations", status: "idea" } })).body.status, "idea", "admin creates projects");
// templates: a project started from one gets copies of its tasks, dependencies remapped
const tpl = d.tables.projects.find((p) => p.is_template && p.name === "Grant application");
assert.equal(d.tables.tasks.filter((t) => t.project_id === tpl.id).length, 8);
const gp = await w(ben, { table: "projects", op: "insert", row: { name: "NEH grant", kind: "operations", status: "active", start_date: "2027-02-01" }, template_id: tpl.id });
assert.equal(gp.body.tasks.length, 8); assert.equal(gp.body.template_id, tpl.id); assert.equal(gp.body.is_template, false);
const [g0, g1, g2, g3, g4, g5, g6] = gp.body.tasks;   // fit, LOI, narrative, budget, SAM.gov, review, submit, reporting
assert.deepEqual(g1.depends_on, [g0.id]); assert.deepEqual(g2.depends_on, [g1.id]); assert.deepEqual(g3.depends_on, [g1.id]);
assert.deepEqual([...g5.depends_on].sort(), [g2.id, g3.id].sort(), "parallel steps join"); assert.deepEqual([...g6.depends_on].sort(), [g5.id, g4.id].sort(), "submit waits on SAM.gov");
assert.ok(String(new Date(gp.body.tasks.find((t) => t.description === "Submit").due).toISOString()).startsWith("2027-02-22"));
assert.equal((await w(jett, { table: "projects", op: "insert", row: { name: "Sneaky", kind: "research" }, template_id: tpl.id })).body.tasks, undefined, "a suggestion doesn't copy a template");
assert.equal((await w(ben, { table: "projects", op: "insert", row: { name: "Bad", kind: "research" }, template_id: gp.body.id })).code, 400, "only templates can be started from");
// save a project as a template: its tasks copied, due dates become offsets, nobody assigned
const saved = await w(ben, { table: "projects", op: "insert", row: { name: "NEH grant workflow", kind: "operations", is_template: true }, from_project: gp.body.id });
assert.equal(saved.body.status, "template"); assert.equal(saved.body.tasks.length, 8);
assert.deepEqual([...saved.body.tasks[5].depends_on].sort(), [saved.body.tasks[2].id, saved.body.tasks[3].id].sort());
assert.equal(saved.body.tasks[6].due_offset_days, 21); assert.equal(saved.body.tasks[6].due, null);
// template steps are tasks on the template; only workflow editors touch them
assert.equal((await w(jett, { table: "tasks", op: "insert", row: { project_id: tpl.id, description: "x" } })).code, 403);
const st = await w(stroud0, { table: "tasks", op: "insert", row: { project_id: tpl.id, position: 9, est_hours: 2, description: "Thank-you note", skill: "writing", due_offset_days: 30, assignee_id: "elin_j" } });
assert.equal(st.code, 200); assert.equal(st.body.assignee_id, null, "template steps aren't assigned");
assert.equal((await w(stroud0, { table: "tasks", op: "update", id: st.body.id, patch: { depends_on: [g0.id], due_offset_days: 31 } })).body.due_offset_days, 31);
assert.equal((await w(jett, { table: "tasks", op: "delete", id: st.body.id })).code, 403);
assert.equal((await w(stroud0, { table: "tasks", op: "delete", id: st.body.id })).code, 200);
// deleting a task drops it from others' prerequisites
const tmp = (await w(ben, { table: "tasks", op: "insert", row: { project_id: gp.body.id, est_hours: 2, description: "tmp" } })).body;
const dep = (await w(ben, { table: "tasks", op: "insert", row: { project_id: gp.body.id, est_hours: 2, description: "after tmp", depends_on: [tmp.id] } })).body;
await w(ben, { table: "tasks", op: "delete", id: tmp.id });
assert.deepEqual((await call(data, { cookie: ben })).body.tables.tasks.find((t) => t.id === dep.id).depends_on, []);
// recurring templates: cron creates each cycle's project once, at the start of its lead window
let made = await runRecurring(new Date("2027-01-01"));
assert.deepEqual(made.map((m) => m.name).sort(), ["Annual conflict of interest statements 2027", "Vermont biennial report 2027"]);
assert.equal((await runRecurring(new Date("2027-01-02"))).length, 0, "no duplicates");
made = await runRecurring(new Date("2027-02-01"));
assert.deepEqual(made.map((m) => m.name), ["Funder disclosure 2027"]);
assert.deepEqual((await runRecurring(new Date("2027-03-02"))).map((m) => m.name), ["Form 990 (annual return) 2027"]);
assert.equal((await runRecurring(new Date("2028-02-15"))).some((m) => m.name.startsWith("Vermont biennial")), false, "biennial skips 2028");
const all1 = (await call(data, { cookie: ben })).body.tables;
const coiP = all1.projects.find((p) => p.name === "Annual conflict of interest statements 2027");
assert.equal(coiP.owner_id, "stroud_b"); assert.equal(coiP.is_template, false);
const coi = all1.tasks.filter((t) => t.project_id === coiP.id);
assert.equal(all1.projects.find((p) => p.name === "Vermont biennial report 2027").owner_id, "kane_l", "the Secretary files the biennial report");
assert.ok(coi.length === 3 && coi.every((t) => t.assignee_id === "stroud_b" && t.due), "template lead gets the tasks, with due dates");
assert.ok(outbox.some((m) => m.to === "stroud@test" && m.subject === "3 new tasks: Annual conflict of interest statements 2027" && /- /.test(m.text)), "cron emails the responsible person one summary");
// task details carry into saved templates
const dt = gp.body.tasks[0];
assert.equal((await w(ben, { table: "tasks", op: "update", id: dt.id, patch: { details: "Check the NEH guidelines PDF" } })).code, 200);
const saved2 = await w(ben, { table: "projects", op: "insert", row: { name: "NEH grant workflow 2", kind: "operations", is_template: true }, from_project: gp.body.id });
assert.equal(saved2.body.tasks[0].details, "Check the NEH guidelines PDF");
// whole project to its PI at creation
const piP = await w(ben, { table: "projects", op: "insert", row: { name: "Second interview", kind: "research", status: "active", owner_id: "strah_h" }, template_id: tpl.id, assign_all: true });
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
const hunterNote = (await call(data, { cookie: ben })).body.tables.messages.find((m) => m.task_id === dec.id);
assert.equal(hunterNote, undefined, "the decline note is private to Jett and the PI");
assert.equal((await w(ben, { table: "tasks", op: "update", id: dec.id, patch: { assignee_id: "hoffer_b" } })).body.assignment, "accepted", "self-assign is accepted");
// suggestions: comments are messages on the project; the board's decision is an admin's message plus a status change
const sg = await w(jett, { table: "projects", op: "insert", row: { kind: "research", name: "Study town listservs" } });
assert.equal((await w(ben, { table: "messages", op: "insert", row: { kind: "comment", project_id: sg.body.id, body: "Good idea", recipient_id: "elin_j" } })).body.recipient_id, null);
assert.equal((await w(jett, { table: "messages", op: "insert", row: { kind: "decision", project_id: sg.body.id, body: "Adopted" } })).code, 403);
assert.equal((await w(stroud0, { table: "messages", op: "insert", row: { kind: "decision", project_id: sg.body.id, body: "Adopted, board 17 Jan" } })).code, 200);
assert.equal((await w(stroud0, { table: "projects", op: "update", id: sg.body.id, patch: { status: "approved" } })).body.status, "approved");
const jm = (await call(data, { cookie: jett })).body.tables.messages;
assert.ok(jm.some((m) => m.kind === "comment" && m.project_id === sg.body.id) && jm.some((m) => m.kind === "decision"), "suggester sees comments and the decision");
// comments need a project the commenter can see
const hidden = all1.projects.find((p) => p.name === "Funder disclosure 2027");
assert.equal((await w(jett, { table: "messages", op: "insert", row: { kind: "comment", project_id: hidden.id, body: "hi" } })).code, 403);
assert.equal((await w(jett, { table: "messages", op: "insert", row: { kind: "comment", task_id: acc.id, body: "On it" } })).body.project_id, piP.body.id, "task comments are filed under the project");
// tasks: admin creates; assignee may change status only
assert.equal((await w(jett, { table: "tasks", op: "insert", row: { project_id: prop.body.id, description: "t" } })).code, 403);
assert.equal((await w(ben, { table: "tasks", op: "insert", row: { project_id: prop.body.id, description: "No estimate" } })).code, 400, "every task needs an approximate time");
const task = (await w(ben, { table: "tasks", op: "insert", row: { project_id: prop.body.id, est_hours: 2, description: "Fix footer", assignee_id: "elin_j" } })).body;
const upd = await w(jett, { table: "tasks", op: "update", id: task.id, patch: { status: "done", description: "hacked" } });
assert.equal(upd.body.status, "done"); assert.equal(upd.body.description, "Fix footer");
// messages: sender forced, private, recipient marks read
const msg = (await w(ben, { table: "messages", op: "insert", row: { recipient_id: "elin_j", body: "hi", sender_id: "elin_j" } })).body;
assert.equal(msg.sender_id, "hoffer_b");
assert.equal((await w(ben, { table: "messages", op: "update", id: msg.id, patch: { read_at: "x" } })).code, 403);
assert.ok((await w(jett, { table: "messages", op: "update", id: msg.id, patch: { read_at: "x" } })).body.read_at);
// email: assigning a task to someone else emails them; a note emails only if it's the first unread one from that sender
const mail = (to, re) => outbox.filter((m) => m.to === to && re.test(m.subject));
assert.equal(mail("jett@test", /^New task: Fix footer$/).length, 1);
const n0 = mail("jett@test", /^Note from/).length;
const n1 = (await w(ben, { table: "messages", op: "insert", row: { kind: "note", recipient_id: "elin_j", body: "First" } })).body;
await w(ben, { table: "messages", op: "insert", row: { kind: "note", recipient_id: "elin_j", body: "Second" } });
assert.equal(mail("jett@test", /^Note from Ben/).length, n0 + 1, "second unread note doesn't email again");
await call(write, { method: "POST", cookie: jett, body: { table: "messages", op: "update", id: n1.id, patch: { read_at: "x" } } });
const un = (await call(data, { cookie: jett })).body.tables.messages.filter((m) => m.kind === "note" && m.sender_id === "hoffer_b" && !m.read_at);
for (const m of un) await w(jett, { table: "messages", op: "update", id: m.id, patch: { read_at: "x" } });
await w(ben, { table: "messages", op: "insert", row: { kind: "note", recipient_id: "elin_j", body: "Third" } });
assert.equal(mail("jett@test", /^Note from Ben/).length, n0 + 2, "once read, the next note emails");
assert.equal(outbox.filter((m) => m.to === "ben@test" && m.subject === `New task: ${dec.description}`).length, 0, "no email for assigning yourself");
assert.equal(outbox.filter((m) => m.to === "ben@test" && m.subject === `New task: ${sTask.description}`).length, 1, "Stroud delegating to Ben emails Ben");
// funding: staff and up see and edit opportunities and matches; pursuing a match starts a Grant application timed to the deadline
assert.equal((await call(data, { cookie: jett })).body.tables.opportunities, undefined, "only the board sees funding");
const opps = (await call(data, { cookie: ben })).body.tables.opportunities;
assert.ok(opps.length >= 8 && opps.some((o) => o.funder === "Vermont Humanities"));
assert.equal((await w(jett, { table: "opportunities", op: "insert", row: { funder: "X" } })).code, 403);
const opp = (await w(ben, { table: "opportunities", op: "insert", row: { funder: "Test Fund", program: "Civic", deadline: "2027-03-01", stage: "watching" } })).body;
const p0 = all1.projects.find((p) => p.name.startsWith("Project 0"));
const fm = (await w(ben, { table: "matches", op: "insert", row: { opportunity_id: opp.id, project_id: p0.id, fit: "Town meeting study" } })).body;
assert.equal(fm.fit, "Town meeting study");
assert.equal((await w(jett, { table: "matches", op: "update", id: fm.id, patch: { pursue: true } })).code, 403);
const pu = (await w(ben, { table: "matches", op: "update", id: fm.id, patch: { pursue: true } })).body;
assert.equal(pu.opportunity.stage, "pursuing"); assert.equal(pu.match.application_id, pu.project.id);
assert.equal(pu.project.name, "Grant: Test Fund, Civic (for Project 0: Who decides the town budget?)");
assert.equal(pu.project.tasks.length, 6, "no LOI or SAM.gov step unless the funder needs them");
const subm = pu.project.tasks.find((t) => t.description === "Submit");
assert.ok(pu.project.tasks.find((t) => t.description.startsWith("Draft the narrative")).depends_on.length === 1, "narrative falls back to waiting on the fit check");
const opp2 = (await w(ben, { table: "opportunities", op: "insert", row: { funder: "Fed Fund", deadline: "2027-06-01", needs_loi: true, needs_sam: true } })).body;
const fm2 = (await w(ben, { table: "matches", op: "insert", row: { opportunity_id: opp2.id, project_id: p0.id } })).body;
assert.equal((await w(ben, { table: "matches", op: "update", id: fm2.id, patch: { pursue: true } })).body.project.tasks.length, 8);
assert.equal(new Date(subm.due).toISOString().slice(0, 10), "2027-03-01", "Submit falls on the deadline");
assert.equal((await w(ben, { table: "matches", op: "update", id: fm.id, patch: { pursue: true } })).code, 400, "only once");
// paperwork: staff and up, plus documents you're asked to sign
const [doc1] = (await pg.query(`insert into documents (title, storage_path, uploaded_by, signer_ids, status) values ('Bylaws', 'p/x', 'hoffer_b', '{}', 'reference') returning id`)).rows;
await pg.query(`insert into documents (title, storage_path, uploaded_by, signer_ids, status) values ('COI form', 'p/y', 'hoffer_b', '{elin_j}', 'to_sign')`);
assert.equal((await call(data, { cookie: ben })).body.tables.documents.length, 2);
assert.deepEqual((await call(data, { cookie: jett })).body.tables.documents.map((x) => x.title), ["COI form"], "volunteer sees only what they must sign");
assert.ok(!(await call(data, { cookie: jett })).body.tables.documents[0].storage_path, "file address stays on the server");
assert.ok(!(await call(data, { cookie: jett })).body.tables.capabilities.some((c) => c.level === "volunteer" && c.action.startsWith("document.")), "volunteers can't upload");
// documents can't be created through /api/write (only /api/upload)
assert.equal((await w(jett, { table: "documents", op: "insert", row: { title: "t", storage_path: "x" } })).code, 403);
// unknown tables / columns
assert.equal((await w(ben, { table: "sessions", op: "insert", row: {} })).code, 400);
const sneaky = (await w(ben, { table: "messages", op: "insert", row: { kind: "announcement", title: "Hi", body: "Welcome", sender_id: "elin_j", "id; drop table people": 1 } })).body;
assert.equal(sneaky.sender_id, "hoffer_b");
assert.equal((await w(jett, { table: "messages", op: "insert", row: { kind: "announcement", title: "x", body: "x" } })).code, 403, "volunteers don't post announcements");
assert.ok((await call(data, { cookie: jett })).body.tables.messages.some((m) => m.kind === "announcement"), "everyone reads announcements");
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
assert.ok(jd.projects.every((p) => p.owner_id === "elin_j" || p.is_template || ["suggested", "not_adopted"].includes(p.status) || jd.tasks.some((t) => t.project_id === p.id && t.assignee_id === "elin_j")));
assert.ok((await call(data, { cookie: ben })).body.tables.projects.length >= 17, "admin sees all");
const addison = await addP(ben, { id: "wanner_a", person: { name: "Addison Wanner", email: "addison@test.org", access_level: "member" }, memberships: [{ body_id: "board", role: "Director", status: "active" }], skills: [], invite: true });
const ac = (await call(verify, { query: { t: new URL(addison.body.invited.devLink).searchParams.get("t") } })).headers["set-cookie"].split(";")[0];
assert.ok((await call(data, { cookie: ac })).body.tables.projects.length >= 17, "board members see all");
// group tasks: the board as a whole (e.g. an approval voted at a meeting); board members change its status, no accept step, no email
const gtask = (await w(ben, { table: "tasks", op: "insert", row: { project_id: piP.body.id, est_hours: 2, description: "Board approval", assignee_id: "elin_j", assignee_body: "board" } })).body;
assert.equal(gtask.assignee_id, null); assert.equal(gtask.assignee_body, "board"); assert.equal(gtask.assignment, null);
assert.equal(outbox.filter((m) => m.subject === "New task: Board approval").length, 0);
assert.equal((await w(ac, { table: "tasks", op: "update", id: gtask.id, patch: { status: "done" } })).body.status, "done", "a board member records it");
assert.equal((await w(jett, { table: "tasks", op: "update", id: gtask.id, patch: { status: "open" } })).code, 403, "not in the group");
const back = (await w(ben, { table: "tasks", op: "update", id: gtask.id, patch: { assignee_id: "elin_j" } })).body;
assert.equal(back.assignee_body, null); assert.equal(back.assignment, "pending");
const f990 = all1.projects.find((p) => p.name === "Form 990 (annual return) 2027");
assert.equal(all1.tasks.find((t) => t.project_id === f990.id && t.description === "Board review").assignee_body, "board", "template group steps carry over");
// feedback: anyone sends, only admins read others'
assert.equal((await w(jett, { table: "messages", op: "insert", row: { kind: "feedback", title: "projects", body: "Tabs are confusing", status: "handled" } })).body.status, "new");
const bm = (await call(data, { cookie: ben })).body.tables.messages.filter((m) => m.kind === "feedback");
assert.equal(bm.at(-1).body, "Tabs are confusing");
assert.equal((await call(data, { cookie: maya })).body.tables.messages.filter((m) => m.kind === "feedback").length, 0);
assert.equal((await w(jett, { table: "messages", op: "update", id: bm.at(-1).id, patch: { status: "x" } })).code, 403);
assert.equal((await w(ben, { table: "messages", op: "update", id: bm.at(-1).id, patch: { status: "handled" } })).body.status, "handled");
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
