// POST {table, op: "insert"|"update"|"delete", row | id+patch}: every write goes through here.
// The rules below are the permission model; keep them in step with the capabilities table.
// Three tables: projects (groups of tasks; templates and suggestions are projects too), tasks, messages.
import { q, requireUser, can, isAdmin, fail, canSeeProject, SUGGESTION, notify, nameOf, inBodies, onBoard } from "./_lib.js";

const projectOf = async (id) => (id ? (await q(`select * from projects where id = $1`, [id]))[0] : null);
const OPP_COLS = ["funder", "program", "type", "amount", "deadline", "deadline_note", "url", "eligibility", "needs_loi", "needs_sam", "notes", "stage"];
const RECUR = ["repeat_years", "anchor_year", "due_month", "due_day", "lead_days"];
const NO_RECUR = Object.fromEntries(RECUR.map((k) => [k, null]));

// per table: columns a client may set, who may insert (returns forced values), what an update may touch, who may delete
const RULES = {
  projects: {
    cols: ["name", "kind", "status", "description", "owner_id", "start_date", "end_date", "is_template", ...RECUR],
    insert: (u, row) => {
      if (row.is_template) return can(u, "workflow.edit") && row.name?.trim() && { status: "template", created_by: u.id };
      if (can(u, "project.create")) return { is_template: false, created_by: u.id, ...NO_RECUR };
      // everyone else suggests: it goes to the board, with the suggester as prospective lead
      return row.name?.trim() && ["research", "editorial", "operations"].includes(row.kind) &&
        { status: "suggested", owner_id: u.id, created_by: u.id, is_template: false, start_date: null, end_date: null, ...NO_RECUR };
    },
    update: (u, old) => old.is_template ? can(u, "workflow.edit") && ["name", "kind", "description", "owner_id", ...RECUR]
      : can(u, "project.edit") ? ["name", "kind", "status", "description", "owner_id", "start_date", "end_date"]
      : old.status === "suggested" && old.created_by === u.id && ["name", "kind", "description"],   // the suggester edits until the board decides
    remove: (u, old) => old.is_template ? can(u, "workflow.edit") : SUGGESTION.includes(old.status) && isAdmin(u),
  },
  tasks: {
    cols: ["project_id", "description", "skill", "est_hours", "assignee_id", "assignee_body", "status", "due", "due_offset_days", "position", "depends_on", "details"],
    insert: async (u, row) => {
      const p = await projectOf(row.project_id);
      if (!p) return false;
      return p.is_template ? can(u, "workflow.edit") && { assignee_id: null, status: "open", due: null } : can(u, "task.create") && { due_offset_days: null };
    },
    // status: only the project's PI/responsible, the task's assignee, or (for a group task) the group's members; other fields: task.edit_any
    update: async (u, old) => {
      const p = await projectOf(old.project_id);
      if (p?.is_template) return can(u, "workflow.edit") && ["description", "skill", "est_hours", "due_offset_days", "position", "depends_on", "details", "assignee_body"];
      const pi = p && p.owner_id === u.id, assignee = old.assignee_id === u.id;
      const group = !!old.assignee_body && (await inBodies(u, [old.assignee_body]));
      const cols = can(u, "task.edit_any") ? ["description", "skill", "est_hours", "assignee_id", "assignee_body", "due", "position", "depends_on", "details"] : pi || assignee || group ? ["details"] : [];
      if (pi || group || (assignee && old.assignment !== "pending")) cols.push("status");
      if (assignee) cols.push("assignment");
      return cols.length > 0 && cols;
    },
    remove: async (u, old) => ((await projectOf(old.project_id))?.is_template ? can(u, "workflow.edit") : can(u, "task.edit_any")),
  },
  messages: {
    cols: ["kind", "recipient_id", "project_id", "task_id", "title", "body", "pinned"],
    insert: async (u, row) => {
      if (!row.body?.trim()) return false;
      const base = { sender_id: u.id, recipient_id: null, project_id: null, task_id: null, pinned: false, status: null };
      switch (row.kind || "note") {
        case "note": return row.recipient_id && { ...base, kind: "note", recipient_id: row.recipient_id, title: null };
        case "feedback": return { ...base, kind: "feedback", status: "new" };
        case "announcement": return can(u, "announcement.post") && { ...base, kind: "announcement", pinned: !!row.pinned };
        case "comment": case "decision": {
          // on a project, or a task (filed under its project); decisions are the board's, recorded by an admin
          const t = row.task_id ? (await q(`select project_id from tasks where id = $1`, [row.task_id]))[0] : null;
          const p = await projectOf(t ? t.project_id : row.project_id);
          if (!p || (row.task_id && !t) || !(await canSeeProject(u, p))) return false;
          if (row.kind === "decision" && !isAdmin(u)) return false;
          return { ...base, kind: row.kind, project_id: p.id, task_id: row.kind === "comment" && t ? row.task_id : null, title: null };
        }
        default: return false;
      }
    },
    update: (u, old) => old.kind === "note" ? old.recipient_id === u.id && ["read_at"]
      : old.kind === "feedback" ? isAdmin(u) && ["status"]
      : old.kind === "announcement" ? can(u, "announcement.post") && ["title", "body", "pinned"] : false,
    remove: (u) => isAdmin(u),
  },
  // funding (the board): opportunities, and matches between an opportunity and a project it could fund
  opportunities: {
    cols: OPP_COLS,
    insert: async (u, row) => (await onBoard(u)) && row.funder?.trim() && { created_by: u.id },
    update: async (u) => (await onBoard(u)) && OPP_COLS,
    remove: (u) => onBoard(u),
  },
  matches: {
    cols: ["opportunity_id", "project_id", "fit"],
    insert: async (u, row) => (await onBoard(u)) && row.opportunity_id && row.project_id && { created_by: u.id, application_id: null },
    update: async (u) => (await onBoard(u)) && ["fit"],
    remove: (u) => onBoard(u),
  },
  skill_vocabulary: {
    cols: ["skill", "description"], key: "skill",
    insert: (u) => can(u, "skill.add") && {},
    update: (u) => can(u, "people.edit") && ["description"],
  },
  documents: {
    cols: ["title", "signer_ids", "status", "note"],
    insert: () => false, // uploads create documents via /api/upload
    update: (u) => can(u, "document.manage") && ["title", "status", "signer_ids", "note"],
  },
};

const pick = (obj, cols) => Object.fromEntries(Object.entries(obj || {}).filter(([k]) => cols.includes(k)));
const clean = (t, r) => { if (t === "documents" && r) delete r.storage_path; return r; };

export default async function handler(req, res) {
  if (req.method !== "POST") return fail(res, 405, "POST only");
  const u = await requireUser(req, res); if (!u) return;
  const { table, op, row, id, patch } = req.body || {};
  const rule = RULES[table];
  if (!rule) return fail(res, 400, "Unknown table");
  const key = rule.key || "id";

  if (op === "insert") {
    const data = pick(row, rule.cols);
    const forced = await rule.insert(u, data);
    if (!forced) return fail(res, 403, "You don't have permission to do that");
    if (table === "tasks" && !(Number(data.est_hours) > 0)) return fail(res, 400, "Give the task an approximate time in hours");
    Object.assign(data, forced);
    if (table === "tasks") {
      if (data.assignee_body) data.assignee_id = null;   // a task goes to a person or a group, not both
      data.assignment = data.assignee_id ? (data.assignee_id === u.id ? "accepted" : "pending") : null;
    }
    // a project started from a template, or saved as one: check the source before writing anything
    const srcId = table !== "projects" ? null : data.is_template ? req.body.from_project : data.status === "suggested" ? null : req.body.template_id;
    const from = await projectOf(srcId);
    if (srcId && (!from || (data.is_template ? !(await canSeeProject(u, from)) : !from.is_template))) return fail(res, 400, "No such template or project");
    if (from && !data.is_template) data.template_id = from.id;
    const cols = Object.keys(data);
    const [r] = await q(`insert into ${table} (${cols.join(", ")}) values (${cols.map((_, i) => "$" + (i + 1)).join(", ")}) returning *`, Object.values(data));
    if (from) r.tasks = await copyTasks(from, r, { assignee: !r.is_template && req.body.assign_all ? r.owner_id : null, actorId: u.id });
    await notifyInsert(u, table, r);
    return res.status(200).json(clean(table, r));
  }
  if (op === "update" && table === "matches" && patch?.pursue) {
    if (!(await onBoard(u))) return fail(res, 403, "You don't have permission to do that");
    const out = await pursue(u, id);
    return out.error ? fail(res, 400, out.error) : res.status(200).json(out);
  }
  if (op === "update") {
    const [old] = await q(`select * from ${table} where ${key} = $1`, [id]);
    if (!old) return fail(res, 404, "Not found");
    const allowed = await rule.update(u, old);
    if (!allowed) return fail(res, 403, "You don't have permission to do that");
    const data = pick(patch, allowed);
    if ("read_at" in data) data.read_at = new Date().toISOString();
    if (table === "tasks" && "est_hours" in data && data.est_hours != null && !(Number(data.est_hours) > 0)) return fail(res, 400, "Hours must be more than zero");
    if (table === "tasks") {
      // a person or a group, not both; a group task has no accept step
      if (data.assignee_body) data.assignee_id = null;
      else if (data.assignee_id) data.assignee_body = null;
      if (data.assignee_body && old.assignee_id) Object.assign(data, { assignment: null, declined_by: null });
      // a new assignee has to accept; assigning yourself counts as accepting
      if ("assignee_id" in data && data.assignee_id !== old.assignee_id) {
        data.assignment = data.assignee_id ? (data.assignee_id === u.id ? "accepted" : "pending") : null;
        data.declined_by = null;
      }
      if ("assignment" in patch) {
        if (old.assignee_id !== u.id) return fail(res, 403, "Only the person it's assigned to can accept or decline");
        if (patch.assignment === "accepted") data.assignment = "accepted";
        else if (patch.assignment === "declined") {
          Object.assign(data, { assignment: null, assignee_id: null, declined_by: u.id });
          const p = await projectOf(old.project_id);
          if (p?.owner_id && p.owner_id !== u.id) {
            const [m] = await q(`insert into messages (kind, sender_id, recipient_id, project_id, task_id, body) values ('note', $1, $2, $3, $4, $5) returning *`,
              [u.id, p.owner_id, p.id, old.id, `I can't take "${old.description}" (${p.name}).${patch.reason ? " " + String(patch.reason).slice(0, 1000) : ""}`]);
            await notifyNote(m);
          }
        } else return fail(res, 400, "Answer must be accepted or declined");
      }
    }
    const cols = Object.keys(data);
    if (!cols.length) return fail(res, 403, "You can't change those fields");
    const [r] = await q(`update ${table} set ${cols.map((c, i) => `${c} = $${i + 1}`).join(", ")} where ${key} = $${cols.length + 1} returning *`, [...Object.values(data), id]);
    if (table === "tasks" && r.assignee_id && r.assignee_id !== old.assignee_id && r.assignee_id !== u.id) await notifyTasks(u.name, r.assignee_id, [r]);
    return res.status(200).json(clean(table, r));
  }
  if (op === "delete") {
    const [old] = await q(`select * from ${table} where ${key} = $1`, [id]);
    if (!old) return fail(res, 404, "Not found");
    if (!rule.remove || !(await rule.remove(u, old))) return fail(res, 403, "You don't have permission to do that");
    await q(`delete from ${table} where ${key} = $1`, [id]);
    if (table === "tasks") await q(`update tasks set depends_on = array_remove(depends_on, $1::uuid) where $1::uuid = any(depends_on)`, [id]);
    return res.status(200).json({ ok: true });
  }
  fail(res, 400, "Unknown op");
}

// ---------- funding ----------
// Pursue a match: start a Grant application project from the template, timed so "Submit" falls on the deadline.
const day = (d) => new Date(String(d).length > 10 ? d : d + "T00:00:00Z").getTime();
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
export async function pursue(u, matchId) {
  const [m] = await q(`select * from matches where id = $1`, [matchId]);
  if (!m) return { error: "No such match" };
  if (m.application_id) return { error: "Already being pursued" };
  const [o] = await q(`select * from opportunities where id = $1`, [m.opportunity_id]);
  const [p] = await q(`select * from projects where id = $1`, [m.project_id]);
  const [tpl] = await q(`select * from projects where is_template and lower(name) = 'grant application'`);
  if (!o || !p || !tpl) return { error: "Needs the opportunity, the project and a \"Grant application\" workflow template" };
  const steps = await q(`select description, due_offset_days from tasks where project_id = $1`, [tpl.id]);
  const submit = steps.find((s) => /^submit/i.test(s.description))?.due_offset_days ?? Math.max(0, ...steps.map((s) => s.due_offset_days || 0));
  const start = o.deadline ? iso(day(o.deadline) - submit * 864e5) : iso(Date.now());
  const name = `Grant: ${o.funder}${o.program ? ", " + o.program : ""} (for ${p.name})`;
  const [a] = await q(`insert into projects (name, kind, status, owner_id, description, start_date, end_date, template_id, created_by)
    values ($1, 'operations', 'active', $2, $3, $4, $5, $6, $2) returning *`,
    [name, u.id, `Application to ${o.funder} to fund "${p.name}".${o.url ? " " + o.url : ""}`, start, o.deadline ? iso(day(o.deadline)) : null, tpl.id]);
  a.tasks = await copyTasks(tpl, a, { actorId: u.id });
  // optional steps: the letter of intent and the SAM.gov check stay only if this funder needs them. Dropping one
  // hands its prerequisites on to the steps that waited for it.
  const drop = a.tasks.filter((t) => (!o.needs_loi && /^letter of intent/i.test(t.description)) || (!o.needs_sam && /^sam\.gov/i.test(t.description)));
  for (const d of drop) {
    for (const t of a.tasks) if ((t.depends_on || []).includes(d.id)) {
      t.depends_on = [...new Set([...t.depends_on.filter((x) => x !== d.id), ...(d.depends_on || [])])];
      await q(`update tasks set depends_on = $1 where id = $2`, [t.depends_on, t.id]);
    }
    await q(`delete from tasks where id = $1`, [d.id]);
  }
  a.tasks = a.tasks.filter((t) => !drop.includes(t));
  // SAM.gov: if Genesis's registration is already done, so is this step
  const sam = a.tasks.find((t) => /^sam\.gov/i.test(t.description));
  if (sam && (await q(`select 1 from tasks t join projects p on p.id = t.project_id where not p.is_template and t.status = 'done' and t.description ilike 'SAM.gov registration%'`)).length) {
    await q(`update tasks set status = 'done' where id = $1`, [sam.id]); sam.status = "done";
  }
  const [match] = await q(`update matches set application_id = $1 where id = $2 returning *`, [a.id, m.id]);
  const [opportunity] = await q(`update opportunities set stage = case when stage = 'watching' then 'pursuing' else stage end where id = $1 returning *`, [o.id]);
  return { match, project: a, opportunity };
}

// ---------- email notifications ----------
// Sent when something lands on someone: tasks assigned to them, and notes (including the note a PI gets
// when a task is declined). Only the first unread note from each person is emailed, so a back-and-forth
// doesn't become an email per message.
export async function notifyTasks(byName, personId, tasks) {
  try { await notifyTasks1(byName, personId, tasks); } catch (e) { console.error("notify failed", e); }
}
async function notifyTasks1(byName, personId, tasks) {
  if (!tasks.length) return;
  const [p] = await q(`select name from projects where id = $1`, [tasks[0].project_id]);
  const list = tasks.map((t) => `- ${t.description}${t.due ? ` (due ${String(t.due).slice(0, 10)})` : ""}`);
  await notify(personId, tasks.length === 1 ? `New task: ${tasks[0].description}` : `${tasks.length} new tasks: ${p?.name || "a project"}`,
    [`${byName} assigned you ${tasks.length === 1 ? "a task" : tasks.length + " tasks"} on ${p?.name || "a project"}:`, "", ...list, "",
     "Accept or decline on your Home page."]);
}
async function notifyInsert(u, table, r) {
  try { await notifyInsert1(u, table, r); } catch (e) { console.error("notify failed", e); }
}
async function notifyInsert1(u, table, r) {
  if (table === "tasks" && r.assignee_id && r.assignee_id !== u.id) return notifyTasks(u.name, r.assignee_id, [r]);
  const given = (r.tasks || []).filter((t) => t.assignee_id && t.assignee_id !== u.id);
  if (table === "projects" && given.length) return notifyTasks(u.name, given[0].assignee_id, given);
  if (table === "messages" && r.kind === "note") return notifyNote(r);
}
export async function notifyNote(m) {
  try { await notifyNote1(m); } catch (e) { console.error("notify failed", e); }
}
async function notifyNote1(m) {
  const [{ n }] = await q(`select count(*)::int as n from messages where kind = 'note' and sender_id = $1 and recipient_id = $2 and read_at is null and id <> $3`,
    [m.sender_id, m.recipient_id, m.id]);
  if (n > 0) return; // they already have an unread note from this person
  const who = await nameOf(m.sender_id), body = m.body.length > 600 ? m.body.slice(0, 600) + "…" : m.body;
  await notify(m.recipient_id, `Note from ${who}`, [`${who} wrote:`, "", body]);
}

// Copy one project's tasks into another, keeping order, details and dependencies. This is both
// "start a project from a template" (due dates counted from the project start) and "save a project
// as a template" (due dates turned into days after the start; nobody assigned).
export async function copyTasks(from, to, { assignee = null, actorId = null } = {}) {
  const src = await q(`select * from tasks where project_id = $1 order by position, description`, [from.id]);
  const day = (d) => new Date(String(d).length > 10 ? d : d + "T00:00:00Z").getTime();
  const start = to.start_date ? day(to.start_date) : Date.now(), fromStart = from.start_date ? day(from.start_date) : null;
  const ids = new Map(), out = [];
  for (const [i, t] of src.entries()) {
    const offset = to.is_template ? (fromStart != null && t.due ? Math.round((day(t.due) - fromStart) / 864e5) : t.due_offset_days) : null;
    const due = !to.is_template && t.due_offset_days != null ? new Date(start + t.due_offset_days * 864e5).toISOString().slice(0, 10) : null;
    const who = to.is_template ? null : assignee, asg = who ? (who === actorId ? "accepted" : "pending") : null;
    const grp = t.assignee_body || null;   // group steps (e.g. board review) stay with the group
    const [n] = await q(`insert into tasks (project_id, description, skill, est_hours, status, position, details, due, due_offset_days, assignee_id, assignment, assignee_body)
      values ($1,$2,$3,$4,'open',$5,$6,$7,$8,$9,$10,$11) returning *`, [to.id, t.description, t.skill, t.est_hours, i, t.details, due, offset, grp ? null : who, grp ? null : asg, grp]);
    ids.set(t.id, n.id); out.push([t, n]);
  }
  for (const [t, n] of out) {
    const deps = (t.depends_on || []).map((d) => ids.get(d)).filter(Boolean);
    if (deps.length) { await q(`update tasks set depends_on = $1 where id = $2`, [deps, n.id]); n.depends_on = deps; }
  }
  return out.map(([, n]) => n);
}
