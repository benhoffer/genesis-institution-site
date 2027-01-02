// Genesis members portal. Static page; data and permissions live behind /api (Vercel functions + Neon Postgres).
// Served locally without the API, it runs on demo data (admin/demo-data.js, not committed).
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (d) => (d ? new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");

let db, me, S = {};          // data layer, current person, state
let sgFilter = "open";
const openProj = new Set(); // projects whose task list is unfolded
let bodyView = "board", skillFilter = null, projFilter = "all", noteTo = null, openThread = null;

// ---------- data layers ----------
function demoDb(seed) {
  const T = structuredClone(seed), files = {};
  const uid = () => crypto.randomUUID();
  const match = (r, m) => Object.entries(m).every(([k, v]) => r[k] === v);
  return {
    demo: true,
    session: async () => {
      const qs = new URLSearchParams(location.search);   // ?as=<person_id>&level=<tier> previews as someone else
      let me = T.people.find((p) => p.id === qs.get("as")) || T.people.find((p) => p.access_level === "owner") || T.people.find((p) => p.access_level === "admin");
      if (qs.get("level")) me = { ...me, access_level: qs.get("level") };
      return { me, tables: structuredClone(T) };
    },
    insert: async (t, row, extra = {}) => {
      const r = { id: uid(), created_at: new Date().toISOString(), ...row };
      if (t === "messages") Object.assign(r, { kind: row.kind || "note", sender_id: me.id, status: row.kind === "feedback" ? "new" : null });
      if (t === "projects") Object.assign(r, row.is_template ? { status: "template" } : { is_template: false }, { created_by: me.id });
      (T[t] ||= []).push(r);
      // the same copy the server does: start a project from a template, or save a project as one
      const from = t === "projects" && T.projects.find((p) => p.id === (row.is_template ? extra.from_project : extra.template_id));
      if (from) {
        if (!r.is_template) r.template_id = from.id;
        const src = T.tasks.filter((x) => x.project_id === from.id).sort((a, b) => (a.position ?? 0) - (b.position ?? 0)), ids = new Map();
        const start = r.start_date ? new Date(r.start_date).getTime() : Date.now(), fromStart = from.start_date ? new Date(from.start_date).getTime() : null;
        r.tasks = src.map((x, i) => {
          const n = { id: uid(), project_id: r.id, description: x.description, skill: x.skill, est_hours: x.est_hours, status: "open", position: i, details: x.details || null,
            due: !r.is_template && x.due_offset_days != null ? new Date(start + x.due_offset_days * 864e5).toISOString().slice(0, 10) : null,
            due_offset_days: r.is_template ? (fromStart != null && x.due ? Math.round((new Date(x.due) - fromStart) / 864e5) : x.due_offset_days) : null,
            assignee_id: !r.is_template && extra.assign_all && !x.assignee_body ? r.owner_id : null, assignee_body: x.assignee_body || null, depends_on: [] };
          n.assignment = n.assignee_id ? (n.assignee_id === me.id ? "accepted" : "pending") : null;
          ids.set(x.id, n.id); T.tasks.push(n); return n;
        });
        src.forEach((x, i) => (r.tasks[i].depends_on = (x.depends_on || []).map((d) => ids.get(d)).filter(Boolean)));
      }
      return structuredClone(r);
    },
    remove: async (t, id) => { T[t] = (T[t] || []).filter((r) => r.id !== id); if (t === "tasks") T.tasks.forEach((x) => (x.depends_on = (x.depends_on || []).filter((d) => d !== id))); },
    update: async (t, m, patch) => {
      (T[t] || []).filter((r) => match(r, m)).forEach((r) => {
        if (t === "tasks" && patch.assignee_body) patch = { ...patch, assignee_id: null, assignment: null, declined_by: null };
        else if (t === "tasks" && patch.assignee_id) patch = { ...patch, assignee_body: null };
        if (t === "tasks" && "assignee_id" in patch && patch.assignee_id && patch.assignee_id !== r.assignee_id) patch = { ...patch, assignment: patch.assignee_id === me.id ? "accepted" : "pending", declined_by: null };
        if (t === "tasks" && patch.assignment === "declined") patch = { assignment: null, assignee_id: null, declined_by: r.assignee_id };
        Object.assign(r, patch);
      });
    },
    upload: async (file, meta, me) => {
      const r = { id: uid(), created_at: new Date().toISOString(), uploaded_by: me.id, ...meta };
      files[r.id] = file; (T.documents ||= []).push(r); return r;
    },
    pursue: async function (m) {   // same as the server: a Grant application project timed so Submit falls on the deadline
      const mt = T.matches.find((x) => x.id === m.id), o = T.opportunities.find((x) => x.id === mt.opportunity_id), p = T.projects.find((x) => x.id === mt.project_id);
      const tpl = T.projects.find((x) => x.is_template && x.name.toLowerCase() === "grant application");
      if (!tpl) throw new Error('Needs a "Grant application" workflow template');
      const steps = T.tasks.filter((t) => t.project_id === tpl.id);
      const submit = steps.find((s) => /^submit/i.test(s.description))?.due_offset_days ?? Math.max(0, ...steps.map((s) => s.due_offset_days || 0));
      const start = o.deadline ? new Date(new Date(o.deadline).getTime() - submit * 864e5).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
      const project = await this.insert("projects", { name: `Grant: ${o.funder}${o.program ? ", " + o.program : ""} (for ${p.name})`, kind: "operations", status: "active", owner_id: me.id,
        description: `Application to ${o.funder} to fund "${p.name}".`, start_date: start, end_date: o.deadline || null }, { template_id: tpl.id });
      const drop = project.tasks.filter((t) => (!o.needs_loi && /^letter of intent/i.test(t.description)) || (!o.needs_sam && /^sam\.gov/i.test(t.description)));
      for (const d of drop) {
        for (const t of [...project.tasks, ...T.tasks]) if ((t.depends_on || []).includes(d.id)) t.depends_on = [...new Set([...t.depends_on.filter((x) => x !== d.id), ...(d.depends_on || [])])];
        T.tasks = T.tasks.filter((t) => t.id !== d.id);
      }
      project.tasks = project.tasks.filter((t) => !drop.includes(t));
      mt.application_id = project.id; if (o.stage === "watching") o.stage = "pursuing";
      return structuredClone({ match: mt, project, opportunity: o });
    },
    download: (doc) => { const f = files[doc.id]; f ? window.open(URL.createObjectURL(f)) : alert("Demo file not available."); },
    requestLink: async () => ({ ok: true }),
    saveProfile: async (me, prof) => {
      const p = T.people.find((x) => x.id === me.id);
      Object.assign(p, { hours_per_week: +prof.hours_per_week, availability_notes: prof.availability_notes, notes: prof.notes, profile_completed_at: p.profile_completed_at || new Date().toISOString() });
      for (const s of prof.skills) if (!T.skill_vocabulary.some((v) => v.skill === s.skill)) T.skill_vocabulary.push({ skill: s.skill });
      T.skills = T.skills.filter((s) => s.person_id !== me.id).concat(prof.skills.map((s) => ({ ...s, person_id: me.id })));
      return structuredClone(p);
    },
    savePerson: async ({ id, person, memberships, skills }) => {
      let p = T.people.find((x) => x.id === id);
      if (!p) { p = { id: person.name.toLowerCase().split(" ").reverse().join("_").slice(0, 20) + "_" + uid().slice(0, 4) }; T.people.push(p); }
      Object.assign(p, person, { hours_per_week: person.hours_per_week === "" ? null : +person.hours_per_week });
      T.memberships = T.memberships.filter((m) => m.person_id !== p.id).concat(memberships.map((m) => ({ ...m, person_id: p.id })));
      for (const s of skills) if (!T.skill_vocabulary.some((v) => v.skill === s.skill)) T.skill_vocabulary.push({ skill: s.skill });
      T.skills = T.skills.filter((s) => s.person_id !== p.id).concat(skills.map((s) => ({ ...s, person_id: p.id })));
      return { person: p, invited: null };
    },
    signOut: async () => location.reload(),
  };
}

function apiDb() {
  const call = async (url, body) => {
    const r = await fetch(url, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || r.statusText); e.status = r.status; throw e; }
    return j;
  };
  return {
    session: async () => { try { return await call("/api/data"); } catch (e) { if (e.status === 401) return null; throw e; } },
    insert: (table, row, extra = {}) => call("/api/write", { table, op: "insert", row, ...extra }),
    remove: (table, id) => call("/api/write", { table, op: "delete", id }),
    update: (table, m, patch) => call("/api/write", { table, op: "update", id: m.id ?? m.skill, patch }),
    upload: async (file, meta) => {
      const qs = new URLSearchParams({ title: meta.title, status: meta.status, signers: meta.signer_ids.join(",") });
      const r = await fetch("/api/upload?" + qs, { method: "POST", body: file,
        headers: { "Content-Type": file.type || "application/octet-stream", "x-filename": encodeURIComponent(file.name) } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || (r.status === 413 ? "File too large (limit 4.5 MB)" : r.statusText));
      return j;
    },
    download: (doc) => window.open("/api/file?id=" + encodeURIComponent(doc.id)),
    pursue: (m) => call("/api/write", { table: "matches", op: "update", id: m.id, patch: { pursue: true } }),
    requestLink: (email) => call("/api/auth/request", { email }),
    savePerson: (payload) => call("/api/person", payload),
    saveProfile: (_me, prof) => call("/api/profile", prof),
    signOut: async () => { await call("/api/auth/logout", {}); location.href = "/admin"; },
  };
}

// ---------- boot ----------
async function boot() {
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  db = local && window.GENESIS_DEMO ? demoDb(window.GENESIS_DEMO) : apiDb();
  let sess;
  try { sess = await db.session(); }
  catch (e) { show("#login"); $("#login-form").hidden = true; $("#login-msg").textContent = "The portal couldn't reach its database: " + e.message; return; }
  if (!sess) {
    show("#login");
    if (new URLSearchParams(location.search).get("login") === "expired") $("#login-msg").textContent = "That link has expired. Enter your email below and we'll send a new one.";
    return;
  }
  S = sess.tables; me = sess.me;
  if (sess.me.caps) S.capabilities = [...S.capabilities, ...sess.me.caps.map((action) => ({ level: me.access_level, action }))];
  whoBar(me.name + (db.demo ? " (demo)" : ""));
  document.querySelectorAll("[data-cap]").forEach((e) => (e.hidden = !can(e.dataset.cap)));
  $("#tab-funding").hidden = !seesFunding(); $("#tab-finances").hidden = !onBoard();
  fillLists();
  $("#tabs").hidden = false; $("#fb-open").hidden = false;
  tab(profileDone() ? (location.hash.slice(1) || "home") : "profile");
}

function show(sel) { document.querySelectorAll("main > section").forEach((s) => (s.hidden = true)); $(sel).hidden = false; }
function whoBar(label) {
  $("#who").innerHTML = me ? `<button class="me-link" id="me-link" title="Your profile">${esc(label)}</button><button id="signout">Sign out</button>` : `<span>${esc(label)}</span><button id="signout">Sign out</button>`;
  if (me) $("#me-link").onclick = () => tab("profile");
  $("#signout").onclick = () => db.signOut();
}
function tab(name) {
  if (!["home", "projects", "suggestions", "workflows", "people", "paperwork", "funding", "finances", "profile"].includes(name) || (name === "funding" && !seesFunding()) || (name === "finances" && !onBoard()) || (name === "workflows" && !staffUp()) || (name === "paperwork" && !seesPaperwork())) name = "home";
  location.hash = name;
  const top = ["suggestions", "workflows", "paperwork"].includes(name) ? "projects" : name;
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === top));
  // Work: projects, suggestions, and (staff and up) workflow templates and paperwork
  document.querySelectorAll(".subnav").forEach((n) => {
    const open = S.projects.filter((p) => p.status === "suggested").length;
    const parts = [["projects", "Projects"], ["suggestions", `Suggestions${open ? ` (${open} open)` : ""}`], ...(staffUp() ? [["workflows", "Workflows"]] : []), ...(seesPaperwork() ? [["paperwork", "Paperwork"]] : [])];
    n.innerHTML = parts.map(([k, l]) => `<button class="chip${k === name ? " on" : ""}" data-sub="${k}">${l}</button>`).join("");
    n.querySelectorAll("[data-sub]").forEach((b) => (b.onclick = () => tab(b.dataset.sub)));
  });
  show("#view-" + name);
  ({ home: renderHome, projects: renderProjects, suggestions: renderSuggestions, workflows: renderTemplates, funding: renderFunding, finances: () => {}, people: renderPeople, paperwork: renderPaperwork, profile: renderProfile })[name]();
}
document.querySelectorAll("#tabs button").forEach((b) => (b.onclick = () => tab(b.dataset.tab)));
// tiered permissions: admins can do everything; other tiers get what `capabilities` lists
const isAdmin = () => ["owner", "admin"].includes(me?.access_level);
const seesFunding = () => onBoard();   // funding: the board, like finances
const onBoard = () => isAdmin() || myBodies().includes("board");   // finances: the board
const staffUp = () => isAdmin() || me?.access_level === "staff";   // sees workflow templates and paperwork
const can = (act) => act === "people.edit" ? me?.access_level === "owner" : isAdmin() || S.capabilities.some((c) => c.level === me?.access_level && c.action === act);
// two primitives, people and tasks. A project groups tasks; a template is a project marked is_template;
// a suggestion is a project the board hasn't taken up yet. Every communication is a message, told apart by kind.
const templates = () => S.projects.filter((p) => p.is_template);
const isSuggestion = (p) => ["suggested", "not_adopted"].includes(p.status);
const msgs = (kind, pred = () => true) => S.messages.filter((m) => m.kind === kind && pred(m)).sort((a, b) => (a.created_at > b.created_at ? 1 : -1));
const slug = (v) => v.trim().toLowerCase().replace(/\s+/g, "_");
const cls = (v) => String(v || "").replace(/\W+/g, "_");
const label = (v) => String(v || "").replace(/_/g, " ");
const PROJECT_STATUSES = ["idea", "approved", "scoped", "pitched", "funded", "active", "done", "declined", "archived"];
const opts = (vals) => vals.map((v) => `<option value="${esc(v)}">`).join("");
function fillLists() {
  $("#dl-people").innerHTML = opts(S.people.map((p) => p.name));
  $("#dl-skills").innerHTML = opts(S.skill_vocabulary.map((v) => v.skill));
  $("#dl-templates").innerHTML = opts(templates().map((t) => t.name));
  $("#dl-status").innerHTML = opts([...new Set([...PROJECT_STATUSES, ...S.projects.filter((p) => !p.is_template && !isSuggestion(p)).map((p) => p.status)])]);
}
const byName = (n) => S.people.find((p) => p.name.toLowerCase() === n.trim().toLowerCase());
const person = (id) => S.people.find((p) => p.id === id);
const nameOf = (id) => person(id)?.name || "—";
const bodyName = (id) => S.bodies.find((b) => b.id === id)?.name || id;
const myBodies = () => S.memberships.filter((m) => m.person_id === me.id && m.status === "active").map((m) => m.body_id);
const whoFor = (t) => t.assignee_body ? bodyName(t.assignee_body) : t.assignee_id ? nameOf(t.assignee_id) : null;

// ---------- login ----------
$("#login-form").onsubmit = async (e) => {
  e.preventDefault();
  const email = $("#login-email").value.trim();
  try {
    const r = await db.requestLink(email);
    $("#login-msg").innerHTML = r.devLink ? `No mail service configured. <a href="${esc(r.devLink)}">Sign in with this link</a> (test environments only).`
      : "If that email is in the Genesis directory, a sign-in link is on its way. It expires in 15 minutes.";
  } catch (err) { $("#login-msg").textContent = "Couldn't send the link: " + err.message; }
};

// ---------- home ----------
function renderHome() {
  $("#profile-nudge").hidden = profileDone();
  const anns = msgs("announcement").sort((a, b) => (b.pinned - a.pinned) || (b.created_at > a.created_at ? 1 : -1));
  $("#ann-list").innerHTML = anns.map((a) => `<div class="card${a.pinned ? " pinned" : ""}"><div class="meta">${a.pinned ? "PINNED · " : ""}${esc(nameOf(a.sender_id))} · ${fmt(a.created_at)}</div><h3>${esc(a.title)}</h3><div>${esc(a.body).replace(/\n/g, "<br>")}</div></div>`).join("") || `<p class="muted">No announcements yet.</p>`;

  renderNotes();

  const fb = isAdmin() ? msgs("feedback").reverse() : [];
  $("#fb-admin").hidden = !isAdmin() || !fb.length;
  $("#fb-list").innerHTML = fb.map((f) => `<div class="card${f.status === "new" ? " unread" : ""}"><div class="meta">${esc(nameOf(f.sender_id))} · ${fmt(f.created_at)} · on ${esc(f.title || "")}</div>
    <div>${esc(f.body).replace(/\n/g, "<br>")}</div>${f.status === "new" ? `<div><button class="small ghost" data-fbdone="${f.id}">Mark handled</button></div>` : `<div class="meta">${esc(f.status)}</div>`}</div>`).join("");
  $("#fb-list").querySelectorAll("[data-fbdone]").forEach((b) => (b.onclick = async () => {
    await db.update("messages", { id: b.dataset.fbdone }, { status: "handled" });
    S.messages.find((f) => f.id === b.dataset.fbdone).status = "handled"; renderHome();
  }));

  const live = new Set(S.projects.filter((p) => p.status !== "archived" && !p.is_template && !isSuggestion(p)).map((p) => p.id));
  const all = S.tasks.filter((t) => t.assignee_id === me.id && t.status !== "done" && live.has(t.project_id));
  const asks = all.filter((t) => t.assignment === "pending"), mine = all.filter((t) => t.assignment !== "pending");
  // blocked tasks stay off Home until their prerequisites are done (they still show on the project)
  const ready = mine.filter((t) => state(t) !== "blocked"), later = mine.length - ready.length;
  const myLoad = load(person(me.id) || me);
  $("#my-load").textContent = all.length ? loadText(myLoad) : "";
  $("#my-tasks").innerHTML = !all.length ? `<p class="muted">Nothing assigned.</p>`
    : !asks.length && !ready.length && later ? `<p class="muted">Nothing to do right now. ${later} task${later > 1 ? "s" : ""} will appear here once what they wait on is done.</p>`
    : `${asks.length ? `<h3>Asked of you: accept or decline</h3>${asks.map((t) => taskRow(t, true)).join("")}` : ""}${ready.length ? `<h3>Ready now</h3>${ready.map((t) => taskRow(t, true)).join("")}` : ""}${later ? `<p class="muted" style="margin-top:8px">${later} more task${later > 1 ? "s" : ""} will appear here once what they wait on is done.</p>` : ""}`;
  // tasks for a group you're in (e.g. board approvals, taken at a meeting)
  const groups = myBodies(), gt = S.tasks.filter((t) => t.assignee_body && groups.includes(t.assignee_body) && t.status !== "done" && live.has(t.project_id));
  $("#group-tasks").innerHTML = gt.length ? groups.filter((b) => gt.some((t) => t.assignee_body === b))
    .map((b) => `<h3>${esc(bodyName(b))}</h3>${gt.filter((t) => t.assignee_body === b).map((t) => taskRow(t, true)).join("")}`).join("") : "";
  wireTaskSelects($("#my-tasks")); wireTaskSelects($("#group-tasks"));
}

$("#ann-form").onsubmit = async (e) => {
  e.preventDefault();
  try {
    const r = await db.insert("messages", { kind: "announcement", title: $("#ann-title").value, body: $("#ann-body").value, pinned: $("#ann-pin").checked });
    S.messages.push(r); e.target.reset(); renderHome();
  } catch (x) { alert("Couldn't post: " + x.message); }
};

// ---------- projects ----------
// workflow state: a task is blocked until every task it depends on is done
const projTasks = (pid) => S.tasks.filter((t) => t.project_id === pid).sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || String(a.description).localeCompare(b.description));
const taskNo = (t) => projTasks(t.project_id).findIndex((x) => x.id === t.id) + 1;
const deps = (t) => (t.depends_on || []).map((id) => S.tasks.find((x) => x.id === id)).filter(Boolean);
function state(t) {
  if (t.status === "done") return "done";
  if (deps(t).some((d) => d.status !== "done")) return "blocked";
  return t.status === "in_progress" ? "in_progress" : "ready";
}
function taskRow(t, showProject) {
  const isPI = S.projects.find((p) => p.id === t.project_id)?.owner_id === me.id;
  const asked = t.assignee_id === me.id && t.assignment === "pending";
  const canStatus = (t.assignee_id === me.id && !asked) || isPI || (t.assignee_body && myBodies().includes(t.assignee_body));
  const canEdit = can("task.edit_any") || canStatus;
  const st = state(t);
  const proj = showProject ? ` <span class="muted">· ${esc(S.projects.find((p) => p.id === t.project_id)?.name || "")}</span>` : "";
  const waiting = deps(t).filter((d) => d.status !== "done");
  const depText = st === "blocked" ? `waiting on ${waiting.map((d) => `#${taskNo(d)}${whoFor(d) ? " (" + whoFor(d) + ")" : ""}`).join(", ")}`
    : deps(t).length ? `after ${deps(t).map((d) => "#" + taskNo(d)).join(", ")}` : "";
  const STATUSES = ["open", "in_progress", "blocked", "done"];
  const status = canStatus
    ? `<select data-task="${t.id}" aria-label="Task status">${[...new Set([...STATUSES, t.status])].map((v) => `<option value="${esc(v)}"${v === t.status ? " selected" : ""}>${esc(label(v))}</option>`).join("")}</select>`
    : `<span class="muted tstat">${esc(label(t.status))}</span>`;
  const full = can("task.edit_any");
  const assign = full
    ? `<select data-asg="${t.id}" aria-label="Assignee"><option value="">unassigned</option><optgroup label="Group">${S.bodies.map((b) =>
        `<option value="body:${b.id}"${b.id === t.assignee_body ? " selected" : ""}>${esc(b.name)}</option>`).join("")}</optgroup><optgroup label="Person">${rankFor(t.skill).map(({ p, sk, load }) =>
        `<option value="${p.id}"${p.id === t.assignee_id ? " selected" : ""}>${esc(p.name)}${sk ? ` · ${t.skill}${sk.level ? " " + sk.level : ""}` : ""} · ${esc(loadText(load, true))}</option>`).join("")}</optgroup></select>`
    : "";
  const fields = full ? `<div class="tfields">
        <label>Skill<select data-tskill="${t.id}"><option value="">none</option>${S.skill_vocabulary.map((v) => `<option${v.skill === t.skill ? " selected" : ""}>${esc(v.skill)}</option>`).join("")}</select></label>
        <label>Hours<input data-thours="${t.id}" type="number" min="0.25" step="0.25" value="${t.est_hours ?? ""}" /></label>
        <label>Due<input data-tdue="${t.id}" type="date" value="${t.due ? String(t.due).slice(0, 10) : ""}" /></label></div>` : "";
  const details = canEdit
    ? `<details class="tdet"><summary>${full ? "Edit task" : t.details ? "Details" : "Add details"}</summary>${fields}
        <textarea data-tdet="${t.id}" rows="3" placeholder="Details: what this involves, links, notes">${esc(t.details || "")}</textarea>
        <div class="row-end"><span class="muted" data-tdmsg="${t.id}" aria-live="polite"></span><button type="button" class="small" data-tdsave="${t.id}">Save</button></div></details>`
    : t.details ? `<details class="tdet"><summary>Details</summary><div class="tdtext">${esc(t.details)}</div></details>` : "";
  const meta = [t.skill, t.est_hours ? `~${+t.est_hours} h` : "no time estimate", t.due && `due ${fmt(t.due + "T12:00")}`, t.assignee_body ? bodyName(t.assignee_body) : t.assignee_id ? nameOf(t.assignee_id) + (t.assignment === "pending" ? " (hasn't accepted yet)" : "") : t.declined_by ? `unassigned: ${nameOf(t.declined_by)} declined` : "unassigned", depText].filter(Boolean).join(" · ");
  return `<div class="task ${st}"><div><span class="n">#${taskNo(t)}</span> ${esc(t.description)}${proj} <span class="pill ${st}">${label(st)}</span><div class="muted">${esc(meta)}</div>${details}</div><div class="tctl">${asked ? `<button class="small" data-accept="${t.id}">Accept</button><button class="small ghost" data-decline="${t.id}">Decline</button>` : ""}${assign}${status}</div></div>`;
}
const rerender = () => tab(location.hash.slice(1) || "home");
function wireTaskSelects(root) {
  root.querySelectorAll("[data-task]").forEach((s) => (s.onchange = async () => {
    const v = s.value; if (!v) return;
    try { await db.update("tasks", { id: s.dataset.task }, { status: v }); S.tasks.find((t) => t.id === s.dataset.task).status = v; rerender(); }
    catch (x) { alert("Couldn't change status: " + x.message); }
  }));
  root.querySelectorAll("[data-tdsave]").forEach((b) => (b.onclick = async () => {
    const id = b.dataset.tdsave, msg = root.querySelector(`[data-tdmsg="${id}"]`), f = (k) => root.querySelector(`[data-${k}="${id}"]`);
    const patch = { details: f("tdet").value.trim() || null };
    if (f("tskill")) Object.assign(patch, { skill: f("tskill").value || null, est_hours: f("thours").value === "" ? null : +f("thours").value, due: f("tdue").value || null });
    try { await db.update("tasks", { id }, patch); Object.assign(S.tasks.find((t) => t.id === id), patch); msg.textContent = "Saved"; if (f("tskill")) setTimeout(rerender, 600); }
    catch (x) { msg.textContent = "Couldn't save: " + x.message; }
  }));
  root.querySelectorAll("[data-accept]").forEach((b) => (b.onclick = async () => {
    try { await db.update("tasks", { id: b.dataset.accept }, { assignment: "accepted" }); S.tasks.find((t) => t.id === b.dataset.accept).assignment = "accepted"; rerender(); }
    catch (x) { alert("Couldn't accept: " + x.message); }
  }));
  root.querySelectorAll("[data-decline]").forEach((b) => (b.onclick = async () => {
    const reason = prompt("Decline this task? Add a reason for the project lead (optional):", ""); if (reason === null) return;
    try {
      await db.update("tasks", { id: b.dataset.decline }, { assignment: "declined", reason: reason.trim() });
      Object.assign(S.tasks.find((t) => t.id === b.dataset.decline), { assignment: null, assignee_id: null, declined_by: me.id }); rerender();
    } catch (x) { alert("Couldn't decline: " + x.message); }
  }));
  root.querySelectorAll("[data-asg]").forEach((s) => (s.onchange = async () => {
    const v = s.value || null, body = v?.startsWith("body:") ? v.slice(5) : null;
    const patch = body ? { assignee_body: body } : { assignee_id: v, assignee_body: null };
    try {
      await db.update("tasks", { id: s.dataset.asg }, patch);
      Object.assign(S.tasks.find((t) => t.id === s.dataset.asg), body ? { assignee_body: body, assignee_id: null, assignment: null, declined_by: null }
        : { assignee_id: v, assignee_body: null, assignment: v ? (v === me.id ? "accepted" : "pending") : null, declined_by: null }); rerender();
    }
    catch (x) { alert("Couldn't assign: " + x.message); }
  }));
}
function renderProjects() {
  const projects = S.projects.filter((p) => !p.is_template && !isSuggestion(p));
  const kinds = ["all", ...new Set(["research", "editorial", "operations", ...projects.map((p) => p.kind)])];
  $("#proj-filters").innerHTML = kinds.map((k) => `<button class="chip${k === projFilter ? " on" : ""}" data-k="${k}">${k}</button>`).join("");
  $("#proj-filters").querySelectorAll("button").forEach((b) => (b.onclick = () => { projFilter = b.dataset.k; renderProjects(); }));
  const archived = projects.filter((p) => p.status === "archived").length;
  $("#proj-filters").insertAdjacentHTML("beforeend", archived ? `<button class="chip${projFilter === "archived" ? " on" : ""}" data-k="archived">archived (${archived})</button>` : "");
  $("#proj-filters").querySelectorAll("button").forEach((b) => (b.onclick = () => { projFilter = b.dataset.k; renderProjects(); }));
  $("#proj-suggest").hidden = can("project.create");
  const list = projects.filter((p) => projFilter === "archived" ? p.status === "archived" : p.status !== "archived" && (projFilter === "all" || p.kind === projFilter));
  $("#proj-list").innerHTML = list.map((p) => {
    const tasks = S.tasks.filter((t) => t.project_id === p.id);
    const open = tasks.filter((t) => t.status !== "done"), hrs = open.reduce((a, t) => a + (+t.est_hours || 0), 0), noEst = open.filter((t) => !t.est_hours).length;
    const done = tasks.filter((t) => t.status === "done").length;
    return `<div class="card"><div class="meta">${esc(p.kind)} · ${leadLabel(p.kind)} ${esc(nameOf(p.owner_id))}${p.end_date ? ` · due ${fmt(String(p.end_date).slice(0, 10) + "T12:00")}` : ""}${tasks.length ? ` · ${done}/${tasks.length} done` : ""}${hrs ? ` · ~${hrs} h open` : ""}${noEst ? ` · ${noEst} without a time estimate` : ""}${p.cycle ? " · recurring" : ""}</div>
      <h3>${esc(p.name)} <span class="pill ${cls(p.status)}">${esc(label(p.status))}</span></h3>
      ${p.description ? `<div>${esc(p.description)}</div>` : ""}
      ${seesFunding() && (S.matches || []).some((m) => m.project_id === p.id) ? `<div class="muted">Possible funding: ${(S.matches || []).filter((m) => m.project_id === p.id).map((m) => esc(oppName(S.opportunities.find((o) => o.id === m.opportunity_id)))).join("; ")}</div>` : ""}
      ${can("project.edit") ? `<div class="leadrow"><label>${leadLabel(p.kind) === "PI" ? "PI" : leadLabel(p.kind) === "responsible" ? "Responsible" : "Lead"}
          <select data-lead="${p.id}"><option value="">nobody</option>${[...S.people].sort((a, b) => a.name.localeCompare(b.name)).map((x) => `<option value="${x.id}"${x.id === p.owner_id ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>
          ${p.owner_id && tasks.some((t) => !t.assignee_id && !t.assignee_body && t.status !== "done") ? `<button class="small ghost" data-assignall="${p.id}">Give all unassigned tasks to ${esc(nameOf(p.owner_id))}</button>` : ""}</div>` : ""}
      <details class="ptasks" data-pt="${p.id}"${openProj.has(p.id) ? " open" : ""}><summary>${tasks.length ? `Tasks · ${done}/${tasks.length} done${(() => { const r = tasks.filter((t) => state(t) === "ready" || state(t) === "in_progress").length, a = tasks.filter((t) => t.assignment === "pending").length; return (r ? ` · ${r} open` : "") + (a ? ` · ${a} awaiting acceptance` : ""); })()}` : "Tasks · none yet"}</summary>
      <div>${projTasks(p.id).map((t) => taskRow(t)).join("")}</div>
      ${can("task.create") ? taskForm(p.id) : ""}</details>
      ${can("workflow.edit") && tasks.length ? `<div class="row-end" style="margin-top:6px"><button class="small ghost" data-savetpl="${p.id}">Save as workflow template</button></div>` : ""}</div>`;
  }).join("") || `<p class="muted">No projects yet.</p>`;
  wireTaskSelects($("#proj-list"));
  $("#proj-list").querySelectorAll("details.ptasks").forEach((d) => (d.ontoggle = () => (d.open ? openProj.add(d.dataset.pt) : openProj.delete(d.dataset.pt))));
  $("#proj-list").querySelectorAll("form[data-proj]").forEach((f) => (f.onsubmit = addTask));
  $("#proj-list").querySelectorAll("input[name=skill]").forEach((s) => { s.oninput = () => suggest(s.form); suggest(s.form); });
  $("#proj-list").querySelectorAll("[data-lead]").forEach((s) => (s.onchange = async () => {
    try { await db.update("projects", { id: s.dataset.lead }, { owner_id: s.value || null }); S.projects.find((x) => x.id === s.dataset.lead).owner_id = s.value || null; renderProjects(); }
    catch (x) { alert("Couldn't change: " + x.message); }
  }));
  $("#proj-list").querySelectorAll("[data-assignall]").forEach((b) => (b.onclick = async () => {
    const pr = S.projects.find((x) => x.id === b.dataset.assignall);
    const todo = S.tasks.filter((t) => t.project_id === pr.id && !t.assignee_id && !t.assignee_body && t.status !== "done");
    b.disabled = true;
    try { for (const t of todo) { await db.update("tasks", { id: t.id }, { assignee_id: pr.owner_id }); Object.assign(t, { assignee_id: pr.owner_id, assignment: pr.owner_id === me.id ? "accepted" : "pending" }); } renderProjects(); }
    catch (x) { alert("Couldn't assign: " + x.message); b.disabled = false; }
  }));
  $("#proj-list").querySelectorAll("[data-savetpl]").forEach((b) => (b.onclick = async () => {
    const pr = S.projects.find((x) => x.id === b.dataset.savetpl);
    const name = prompt("Name for this workflow template:", pr.name); if (!name?.trim()) return;
    try {
      const r = await db.insert("projects", { name: name.trim(), kind: pr.kind, description: "From project: " + pr.name, is_template: true }, { from_project: pr.id });
      const steps = r.tasks || []; delete r.tasks;
      S.projects.push(r); S.tasks.push(...steps); fillLists(); renderProjects();
      alert(`Saved "${r.name}" with ${steps.length} steps.`);
    } catch (x) { alert("Couldn't save: " + x.message); }
  }));
}
const leadLabel = (kind) => kind === "research" ? "PI" : kind === "editorial" ? "editor" : kind === "operations" ? "responsible" : "lead";
// ---------- suggestions ----------
// A suggestion is a project with status "suggested". Comments and the board's decision are messages on it.
// Adopting it makes it a real project ("approved"), with the suggester as prospective PI.
const SG_STATUS = { open: "open: goes to the next board meeting", adopted: "adopted", not_adopted: "not adopted" };
const decisions = (p) => msgs("decision", (m) => m.project_id === p.id);
const sgState = (p) => p.status === "suggested" ? "open" : p.status === "not_adopted" ? "not_adopted" : "adopted";
const suggestionList = () => S.projects.filter((p) => !p.is_template && (isSuggestion(p) || decisions(p).length));
function renderSuggestions() {
  const all = suggestionList();
  $("#sg-filters").innerHTML = Object.keys(SG_STATUS).map((k) => `<button class="chip${k === sgFilter ? " on" : ""}" data-sf="${k}">${label(k)} (${all.filter((p) => sgState(p) === k).length})</button>`).join("");
  $("#sg-filters").querySelectorAll("[data-sf]").forEach((b) => (b.onclick = () => { sgFilter = b.dataset.sf; renderSuggestions(); }));
  const list = all.filter((p) => sgState(p) === sgFilter).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const admin = isAdmin();
  $("#sg-list").innerHTML = list.map((p) => {
    const cs = msgs("comment", (m) => m.project_id === p.id), st = sgState(p), dec = decisions(p);
    return `<div class="card"><div class="meta">${esc(p.kind)} · suggested by ${esc(nameOf(p.created_by || p.owner_id))} · ${fmt(p.created_at)}</div>
      <h3>${esc(p.name)} <span class="pill ${st === "adopted" ? "active" : st === "open" ? "ready" : "pending"}">${esc(label(st))}</span></h3>
      ${p.description ? `<div class="tdtext">${esc(p.description)}</div>` : ""}
      ${dec.map((m) => `<div class="meta" style="margin-top:6px">Board (${fmt(m.created_at)}): ${esc(m.body)}</div>`).join("")}
      ${st === "adopted" ? `<div class="meta">Now a project: ${esc(label(p.status))} · ${leadLabel(p.kind)} ${esc(nameOf(p.owner_id))}</div>` : ""}
      <details class="ptasks"><summary>${cs.length ? `${cs.length} comment${cs.length > 1 ? "s" : ""}` : "Comment"}</summary>
        ${cs.map((c) => `<div class="sgc"><span class="meta">${esc(nameOf(c.sender_id))} · ${fmt(c.created_at)}</span><div class="tdtext">${esc(c.body)}</div></div>`).join("")}
        <form class="sgc-form" data-sgc="${p.id}"><textarea name="body" rows="2" placeholder="Add a comment" required></textarea><button class="small">Comment</button></form>
      </details>
      ${admin ? `<form class="sg-decide" data-sgd="${p.id}"><select name="status">${Object.keys(SG_STATUS).map((k) => `<option value="${k}"${k === st ? " selected" : ""}>${esc(SG_STATUS[k])}</option>`).join("")}</select>
        <input name="note" placeholder="Board decision: date, reason" /><button class="small">Record</button></form>` : ""}
    </div>`;
  }).join("") || `<p class="muted">None ${sgFilter === "open" ? "open right now" : label(sgFilter)}.</p>`;
  $("#sg-list").querySelectorAll("form[data-sgc]").forEach((f) => (f.onsubmit = async (e) => {
    e.preventDefault();
    try { S.messages.push(await db.insert("messages", { kind: "comment", project_id: f.dataset.sgc, body: f.body.value.trim() })); renderSuggestions();
      $(`form[data-sgc="${f.dataset.sgc}"]`)?.closest("details")?.setAttribute("open", ""); }
    catch (x) { alert("Couldn't comment: " + x.message); }
  }));
  $("#sg-list").querySelectorAll("form[data-sgd]").forEach((f) => (f.onsubmit = async (e) => {
    e.preventDefault();
    const p = S.projects.find((x) => x.id === f.dataset.sgd), want = f.status.value, note = f.note.value.trim();
    // adopting a suggestion approves it as a project; an already-adopted project keeps its status
    const status = want === "open" ? "suggested" : want === "not_adopted" ? "not_adopted" : isSuggestion(p) ? "approved" : p.status;
    if (status === p.status && !note) return;
    try {
      S.messages.push(await db.insert("messages", { kind: "decision", project_id: p.id, body: note || SG_STATUS[want] }));
      if (status !== p.status) { await db.update("projects", { id: p.id }, { status }); p.status = status; }
      fillLists(); tab("suggestions");
    } catch (x) { alert("Couldn't record: " + x.message); }
  }));
}
$("#proj-suggest a").onclick = (e) => { e.preventDefault(); tab("suggestions"); };
$("#sg-form").onsubmit = async (e) => {
  e.preventDefault();
  try {
    const r = await db.insert("projects", { kind: $("#sg-kind").value, name: $("#sg-title").value.trim(), description: $("#sg-body").value.trim() || null, status: "suggested", owner_id: me.id });
    S.projects.push({ created_by: me.id, ...r });
    e.target.reset(); sgFilter = "open"; tab("suggestions"); $("#sg-msg").textContent = "Added. It goes to the next board meeting.";
  } catch (x) { $("#sg-msg").textContent = "Couldn't add: " + x.message; }
};
$("#sg-copy").onclick = async () => {
  const open = S.projects.filter((p) => p.status === "suggested").sort((a, b) => a.kind.localeCompare(b.kind) || (a.created_at > b.created_at ? 1 : -1));
  const md = `## Project suggestions for the board (${open.length})\n\n` + open.map((p) => {
    const cs = msgs("comment", (m) => m.project_id === p.id);
    return `### ${p.name} (${p.kind})\nSuggested by ${nameOf(p.created_by || p.owner_id)}, ${fmt(p.created_at)}\n\n${p.description || ""}${cs.length ? "\n\nComments:\n" + cs.map((c) => `- ${nameOf(c.sender_id)}: ${c.body.replace(/\n/g, " ")}`).join("\n") : ""}`;
  }).join("\n\n");
  await navigator.clipboard.writeText(md); $("#sg-copy").textContent = "Copied"; setTimeout(() => ($("#sg-copy").textContent = "Copy open list for the board packet"), 1500);
};

// ---------- workflow templates ----------
// A template is a project marked is_template; its tasks are the steps, with due dates as days after the start.
// Recurring templates create a project each cycle, led by the template's lead, who gets its tasks.
function renderTemplates() {
  if (!staffUp()) return;
  const tpls = templates().sort((a, b) => a.name.localeCompare(b.name));
  const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  $("#tpl-list").innerHTML = tpls.map((t) => {
    const steps = projTasks(t.id);
    const rec = t.repeat_years ? `Repeats ${t.repeat_years === 1 ? "every year" : `every ${t.repeat_years} years`}${t.anchor_year && t.repeat_years > 1 ? ` (from ${t.anchor_year})` : ""} · due ${MONTHS[t.due_month - 1]} ${t.due_day} · starts ${t.lead_days ?? 60} days before${t.owner_id ? " · goes to " + nameOf(t.owner_id) : ""}` : "One-off: used when you create a project";
    return `<div class="card"><h3>${esc(t.name)}</h3>${t.description ? `<div class="muted">${esc(t.description)}</div>` : ""}
      <div class="meta">${esc(rec)} <button class="small ghost" data-rec="${t.id}">${t.repeat_years ? "Change schedule" : "Make recurring"}</button></div>
      <form class="rec-form" data-recform="${t.id}" hidden>
        <label>Repeat every<select name="every"><option value="">never (one-off)</option><option value="1"${t.repeat_years === 1 ? " selected" : ""}>1 year</option><option value="2"${t.repeat_years === 2 ? " selected" : ""}>2 years</option></select></label>
        <label>Deadline month<input name="month" type="number" min="1" max="12" value="${t.due_month ?? ""}" /></label>
        <label>Day<input name="day" type="number" min="1" max="31" value="${t.due_day ?? ""}" /></label>
        <label>Start days before<input name="lead" type="number" min="0" max="365" value="${t.lead_days ?? 60}" /></label>
        <label>First year (for every 2 years)<input name="anchor" type="number" min="2026" max="2100" value="${t.anchor_year ?? ""}" /></label>
        <label>Responsible (gets the tasks)<input name="assignee" list="dl-people" value="${esc(t.owner_id ? nameOf(t.owner_id) : "")}" /></label>
        <button class="small">Save schedule</button><span class="field-err" aria-live="polite"></span>
      </form>
      <div>${steps.map((s, i) => `<div class="step"><span class="n">${i + 1}</span><span>${esc(s.description)}</span>
        <span class="muted">${[s.skill, s.est_hours ? `~${+s.est_hours} h` : "no time estimate", s.due_offset_days != null && `day ${s.due_offset_days}`, deps(s).length ? `after ${deps(s).map(taskNo).join(", ")}` : ""].filter(Boolean).join(" · ")}</span>
        <button data-rmstep="${s.id}" aria-label="Delete step">×</button></div>`).join("") || `<p class="muted">No steps yet.</p>`}</div>
      <form class="step-form" data-tpl="${t.id}"><input name="description" placeholder="New step" required />
        <input name="skill" list="dl-skills" placeholder="Skill" /><input name="hours" type="number" min="0.25" step="0.25" placeholder="Hours" title="Roughly how many hours the step takes" required /><input name="offset" type="number" min="0" placeholder="Day" title="Days after the project starts" />
        <input name="after" placeholder="After step #" title="Steps that must finish first, e.g. 2,3. Blank: no prerequisite." />
        <button class="small">Add step</button><span class="field-err" style="grid-column:1/-1" aria-live="polite"></span></form></div>`;
  }).join("");
  if (!can("workflow.edit")) { $("#tpl-list").querySelectorAll("[data-rec], form, [data-rmstep]").forEach((e) => e.remove()); return; }   // staff read; editors edit
  $("#tpl-list").querySelectorAll("[data-rec]").forEach((b) => (b.onclick = () => { const f = $(`[data-recform="${b.dataset.rec}"]`); f.hidden = !f.hidden; }));
  $("#tpl-list").querySelectorAll("form[data-recform]").forEach((f) => (f.onsubmit = async (e) => {
    e.preventDefault(); const err = f.querySelector(".field-err"); err.textContent = "";
    const every = f.every.value ? +f.every.value : null, month = +f.month.value, day = +f.day.value;
    if (every && !(month >= 1 && month <= 12 && day >= 1 && day <= 31)) { err.textContent = "Give the deadline's month (1–12) and day."; return; }
    if (every === 2 && !f.anchor.value) { err.textContent = "For every 2 years, give a year the deadline falls in."; return; }
    const who = f.assignee.value.trim() ? byName(f.assignee.value) : null;
    if (f.assignee.value.trim() && !who) { err.textContent = `"${f.assignee.value}" isn't in the directory.`; return; }
    const patch = { repeat_years: every, due_month: every ? month : null, due_day: every ? day : null, lead_days: +f.lead.value || 60,
      anchor_year: f.anchor.value ? +f.anchor.value : null, owner_id: who?.id || null };
    try { await db.update("projects", { id: f.dataset.recform }, patch); Object.assign(S.projects.find((t) => t.id === f.dataset.recform), patch); renderTemplates(); }
    catch (x) { err.textContent = "Couldn't save: " + x.message; }
  }));
  $("#tpl-list").querySelectorAll("[data-rmstep]").forEach((b) => (b.onclick = async () => {
    const id = b.dataset.rmstep;
    try { await db.remove("tasks", id); S.tasks = S.tasks.filter((t) => t.id !== id); S.tasks.forEach((t) => (t.depends_on = (t.depends_on || []).filter((d) => d !== id))); renderTemplates(); }
    catch (x) { alert("Couldn't delete: " + x.message); }
  }));
  $("#tpl-list").querySelectorAll("form[data-tpl]").forEach((f) => (f.onsubmit = async (e) => {
    e.preventDefault(); const err = f.querySelector(".field-err");
    const skill = f.skill.value.trim() ? slug(f.skill.value).replace(/_/g, "-") : null;
    if (skill && !S.skill_vocabulary.some((v) => v.skill === skill)) { err.textContent = `"${skill}" isn't a listed skill. Pick one from the list.`; return; }
    const steps = projTasks(f.dataset.tpl), raw = f.after.value.trim();
    let depends_on = [];
    if (raw && !/^(0|none|-)$/i.test(raw)) {
      const nums = raw.split(/[\s,]+/).map(Number);
      if (nums.some((n) => !Number.isInteger(n) || n < 1 || n > steps.length)) { err.textContent = `"After" must be step numbers between 1 and ${steps.length}.`; return; }
      depends_on = nums.map((n) => steps[n - 1].id);
    }
    try {
      const r = await db.insert("tasks", { project_id: f.dataset.tpl, position: Math.max(-1, ...steps.map((s) => s.position ?? 0)) + 1, description: f.description.value.trim(), skill,
        due_offset_days: f.offset.value === "" ? null : +f.offset.value, est_hours: +f.hours.value, depends_on, status: "open" });
      S.tasks.push(r); renderTemplates();
    } catch (x) { err.textContent = "Couldn't add: " + x.message; }
  }));
}
$("#tpl-form").onsubmit = async (e) => {
  e.preventDefault();
  try {
    const r = await db.insert("projects", { name: $("#tpl-name").value.trim(), description: $("#tpl-desc").value.trim() || null, kind: "operations", is_template: true });
    S.projects.push(r); e.target.reset(); fillLists(); renderTemplates();
  } catch (x) { alert("Couldn't add template: " + x.message); }
};

function taskForm(pid) {
  return `<form data-proj="${pid}" style="display:grid;grid-template-columns:2fr 1.1fr .6fr 1.3fr .6fr auto;gap:6px;margin-top:8px">
    <input name="description" placeholder="New task" required />
    <input name="skill" list="dl-skills" placeholder="Skill: pick or type" />
    <input name="hours" type="number" min="0.25" step="0.25" placeholder="Hours" title="Roughly how many hours the task takes in total" required />
    <input name="assignee" list="dl-asg-${pid}" placeholder="Assignee: person or group" /><datalist id="dl-asg-${pid}"></datalist>
    <input name="after" placeholder="After #" title="Task numbers that must be done first, e.g. 2,3. Blank: no prerequisite." />
    <button class="small">Add</button>
    <textarea name="details" rows="2" placeholder="Details (optional): what this involves, links, notes" style="grid-column:1/-1"></textarea><span class="field-err" style="grid-column:1/-1" aria-live="polite"></span></form>`;
}
// time: every task carries an approximate total in hours. A person's load is the hours of their open tasks,
// and dividing by the hours a week they give says how many weeks of work they already have.
function load(p) {
  const open = S.tasks.filter((t) => t.assignee_id === p.id && t.status !== "done");
  const h = open.reduce((a, t) => a + (+t.est_hours || 0), 0);
  return { h, wk: p.hours_per_week > 0 ? h / p.hours_per_week : null, gives: p.hours_per_week, unknown: open.filter((t) => !t.est_hours).length };
}
const num = (x) => (Math.round(x * 10) / 10).toString();
const loadText = (l, short) => `${num(l.h)} h open${l.wk != null ? ` ≈ ${num(l.wk)} wk${short ? "" : ` at ${num(l.gives)} h/wk`}` : short ? "" : " · weekly hours unknown"}${l.unknown && !short ? ` · ${l.unknown} task${l.unknown > 1 ? "s" : ""} without an estimate` : ""}`;
// people ranked for a skill: who has it (and how well), then who has the least work queued (in weeks)
function rankFor(skill) {
  return S.people.map((p) => {
    const sk = skill ? S.skills.find((s) => s.person_id === p.id && s.skill === skill) : null;
    return { p, sk, load: load(p) };
  }).sort((a, b) => (!!b.sk - !!a.sk) || ((b.sk?.level || 0) - (a.sk?.level || 0)) || ((a.load.wk ?? 1e9) - (b.load.wk ?? 1e9)) || a.p.name.localeCompare(b.p.name));
}
function suggest(form) {
  const skill = slug(form.skill.value).replace(/_/g, "-");
  const ranked = rankFor(skill);
  form.querySelector("datalist").innerHTML = S.bodies.map((b) => `<option value="${esc(b.name)}" label="group">`).join("") + ranked.map(({ p, sk, load }) =>
    `<option value="${esc(p.name)}" label="${sk ? "has skill" + (sk.level ? " · level " + sk.level + " · " : " · ") : ""}${esc(loadText(load, true))}">`).join("");
}
async function addTask(e) {
  e.preventDefault(); const f = e.target, err = f.querySelector(".field-err"); err.textContent = "";
  let skill = f.skill.value.trim() ? slug(f.skill.value).replace(/_/g, "-") : null;
  const grp = S.bodies.find((b) => b.name.toLowerCase() === f.assignee.value.trim().toLowerCase());
  const who = f.assignee.value.trim() && !grp ? byName(f.assignee.value) : null;
  if (f.assignee.value.trim() && !who && !grp) { err.textContent = `"${f.assignee.value}" isn't in the directory. Pick a name or group from the list.`; return; }
  try {
    if (skill && !S.skill_vocabulary.some((v) => v.skill === skill)) {
      if (!can("skill.add")) { err.textContent = `"${skill}" isn't a listed skill. Pick one from the list.`; return; }
      S.skill_vocabulary.push(await db.insert("skill_vocabulary", { skill, description: null })); fillLists();
    }
    const existing = projTasks(f.dataset.proj), raw = f.after.value.trim();
    let depends_on;
    if (!raw || /^(0|none|-)$/i.test(raw)) depends_on = [];
    else {
      const nums = raw.split(/[\s,]+/).map(Number);
      if (nums.some((n) => !Number.isInteger(n) || n < 1 || n > existing.length)) { err.textContent = `"After" must be task numbers between 1 and ${existing.length}, e.g. 2,3.`; return; }
      depends_on = nums.map((n) => existing[n - 1].id);
    }
    const position = existing.length ? Math.max(...existing.map((t) => t.position ?? 0)) + 1 : 0;
    const r = await db.insert("tasks", { project_id: f.dataset.proj, description: f.description.value, skill, position, depends_on,
      est_hours: +f.hours.value, assignee_id: who?.id || null, assignee_body: grp?.id || null, status: "open", details: f.details.value.trim() || null });
    S.tasks.push(r); renderProjects();
  } catch (x) { err.textContent = "Couldn't add: " + x.message; }
}
$("#proj-form").onsubmit = async (e) => {
  e.preventDefault();
  const status = slug($("#proj-status").value) || "idea";
  const tname = $("#proj-template").value.trim();
  const tpl = tname ? templates().find((t) => t.name.toLowerCase() === tname.toLowerCase()) : null;
  if (tname && !tpl) { $("#proj-note").textContent = `No workflow template called "${tname}". Pick one from the list or leave it blank.`; return; }
  const leadName = $("#proj-lead").value.trim();
  const lead = leadName ? byName(leadName) : me;
  if (!lead) { $("#proj-note").textContent = `"${leadName}" isn't in the directory. Pick a name from the list.`; return; }
  const assignAll = $("#proj-assignall").checked;
  try {
    const r = await db.insert("projects", { name: $("#proj-name").value, kind: slug($("#proj-kind").value) || "research", status, description: $("#proj-desc").value, owner_id: lead.id,
      start_date: tpl ? new Date().toISOString().slice(0, 10) : null }, tpl ? { template_id: tpl.id, assign_all: assignAll } : {});
    const tasks = r.tasks || []; delete r.tasks;
    S.projects.push(r); S.tasks.push(...tasks); e.target.reset(); fillLists(); renderProjects();
    if (tpl) $("#proj-note").textContent = `Created with ${tasks.length} tasks from "${tpl.name}".`;
  } catch (x) { $("#proj-note").textContent = "Couldn't add: " + x.message; }
};

// ---------- people ----------
function renderPeople() {
  const ORDER = ["board", "advisory", "staff", "volunteers"];
  const rank = (id) => (ORDER.indexOf(id) + 1 || 99);
  const unassigned = S.people.filter((p) => !S.memberships.some((m) => m.person_id === p.id));
  const views = [...[...S.bodies].sort((a, b) => rank(a.id) - rank(b.id)).map((b) => ({ id: b.id, name: b.name, basis: b.basis })),
    ...(unassigned.length ? [{ id: "none", name: "Not in a group", basis: "" }] : []), { id: "skill", name: "By skill", basis: "Filter by a skill tag" }];
  if (bodyView === "none" && !unassigned.length) bodyView = views[0].id;
  $("#bodies").innerHTML = views.map((v) => {
    const ms = S.memberships.filter((m) => m.body_id === v.id), act = ms.filter((m) => m.status === "active").length, pend = ms.length - act;
    const count = v.id === "skill" ? v.basis : v.id === "none" ? `${unassigned.length} people` : `${act} active${pend ? `, ${pend} pending` : ""}`;
    return `<button class="body-card${v.id === bodyView ? " on" : ""}" data-b="${v.id}"><div class="n">${esc(v.name)}</div><div class="c">${esc(count)}</div></button>`;
  }).join("");
  $("#bodies").querySelectorAll("button").forEach((b) => (b.onclick = () => { bodyView = b.dataset.b; if (bodyView !== "skill") skillFilter = null; renderPeople(); }));

  $("#skill-search").hidden = bodyView !== "skill";
  if (bodyView === "skill") renderSkillOpts();
  let rows;
  if (bodyView === "skill") {
    rows = S.people.filter((p) => !skillFilter || S.skills.some((s) => s.person_id === p.id && s.skill === skillFilter))
      .map((p) => ({ p, role: S.memberships.filter((m) => m.person_id === p.id).map((m) => m.role).join("; ") }));
    $("#people-sum").textContent = skillFilter ? `${skillFilter}: ${rows.length} people` : "Everyone. Click a skill tag to filter.";
  } else if (bodyView === "none") {
    rows = unassigned.map((p) => ({ p, role: p.access_level }));
    $("#people-sum").textContent = "Not on the board, advisory board, staff or volunteers. Edit a person to add them to a group.";
  } else {
    rows = S.memberships.filter((m) => m.body_id === bodyView).map((m) => ({ p: person(m.person_id), role: m.role, status: m.status })).filter((r) => r.p);
    const known = rows.filter((r) => r.p.hours_per_week != null);
    $("#people-sum").textContent = `Known hours: ${known.reduce((a, r) => a + +r.p.hours_per_week, 0)} h/wk from ${known.length} of ${rows.length} people`;
  }
  $("#people-list").innerHTML = rows.map(({ p, role, status }) => {
    const other = S.memberships.filter((m) => m.person_id === p.id && m.body_id !== bodyView).map((m) => S.bodies.find((b) => b.id === m.body_id)?.name.toLowerCase());
    const tags = S.skills.filter((s) => s.person_id === p.id).map((s) => `<button class="tag${s.skill === skillFilter ? " on" : ""}" data-s="${esc(s.skill)}">${esc(s.skill)}${s.level ? " · " + s.level : ""}</button>`).join("") || `<span class="rl">skills not recorded</span>`;
    const free = p.hours_per_week == null ? "hours ?" : `${p.hours_per_week} h/wk · ${loadText(load(p), true)}`;
    return `<div class="person"><div><div class="nm">${esc(p.name)}</div><div class="rl">${esc(role || "")}${other.length ? " · also " + esc(other.join(", ")) : ""}</div>
      ${p.availability_notes ? `<div class="rl">${esc(p.availability_notes)}</div>` : ""}<div>${tags}</div></div>
      <div class="right"><span class="hours">${free}</span>${status ? `<span class="pill ${status}">${status}</span>` : ""}
      ${p.id !== me.id ? `<button class="small ghost" data-note="${p.id}">Write a note</button>` : ""}
      ${can("people.edit") ? `<button class="small ghost" data-edit="${p.id}">Edit</button>` : ""}</div></div>`;
  }).join("");
  $("#people-list").querySelectorAll("[data-s]").forEach((b) => (b.onclick = () => { skillFilter = skillFilter === b.dataset.s ? null : b.dataset.s; bodyView = "skill"; renderPeople(); }));
  $("#people-list").querySelectorAll("[data-note]").forEach((b) => (b.onclick = () => openNote(b.dataset.note)));
  $("#people-list").querySelectorAll("[data-edit]").forEach((b) => (b.onclick = () => openPerson(b.dataset.edit)));
}

function renderSkillOpts() {
  const q = $("#skill-q").value.trim().toLowerCase();
  const count = (sk) => S.skills.filter((s) => s.skill === sk).length;
  const list = S.skill_vocabulary.map((v) => v.skill).filter((sk) => !q || sk.includes(q) || (S.skill_vocabulary.find((v) => v.skill === sk)?.description || "").toLowerCase().includes(q))
    .sort((a, b) => count(b) - count(a) || a.localeCompare(b));
  $("#skill-opts").innerHTML = list.map((sk) => `<button class="tag${sk === skillFilter ? " on" : ""}" data-opt="${esc(sk)}">${esc(sk)} · ${count(sk)}</button>`).join("") || `<span class="muted">No skill matches.</span>`;
  $("#skill-opts").querySelectorAll("[data-opt]").forEach((b) => (b.onclick = () => { skillFilter = skillFilter === b.dataset.opt ? null : b.dataset.opt; renderPeople(); }));
}
$("#skill-q").oninput = () => renderSkillOpts();
$("#skill-q").onkeydown = (e) => {
  if (e.key === "Enter") { const first = $("#skill-opts [data-opt]"); if (first) { skillFilter = first.dataset.opt; renderPeople(); } }
  if (e.key === "Escape") { $("#skill-q").value = ""; skillFilter = null; renderPeople(); }
};

// ---------- your profile ----------
const profileDone = () => !!(me.profile_completed_at || person(me.id)?.profile_completed_at);
let prSkills = [];
function renderProfile() {
  const p = person(me.id) || me;
  $("#welcome").hidden = profileDone();
  const roles = S.memberships.filter((m) => m.person_id === me.id)
    .map((m) => `${esc(S.bodies.find((b) => b.id === m.body_id)?.name)}${m.role ? ": " + esc(m.role) : ""}${m.status === "pending" ? " (pending)" : ""}`).join("<br>") || "None yet";
  $("#profile-fixed").innerHTML = `<dl><dt>Name</dt><dd>${esc(p.name)}</dd><dt>Email</dt><dd>${esc(p.email || "")}</dd>
    <dt>Roles</dt><dd>${roles}</dd><dt>Access</dt><dd>${esc(me.access_level)}</dd></dl>
    <p class="muted" style="margin-top:8px">Name, email, roles and access are set by Ben. Ask him to change them.</p>`;
  $("#pr-hours").value = p.hours_per_week ?? ""; $("#pr-avail").value = p.availability_notes || ""; $("#pr-notes").value = p.notes || "";
  prSkills = S.skills.filter((s) => s.person_id === me.id).map((s) => ({ skill: s.skill, level: s.level }));
  renderPrSkills(); $("#pr-msg").textContent = "";
  $("#pr-save").textContent = profileDone() ? "Save profile" : "Save and continue";
}
// skill picker: type to filter the fixed list; a new skill needs a deliberate "Add new skill" choice
const normSkill = (v) => String(v || "").trim().toLowerCase().replace(/[\s_]+/g, "-").slice(0, 60);
function skillPicker(input, onPick, msg) {
  input.removeAttribute("list");
  input.parentElement.style.position = "relative";
  const box = document.createElement("div"); box.className = "sk-menu"; box.hidden = true; box.setAttribute("role", "listbox");
  input.parentElement.appendChild(box);
  let items = [], active = -1;
  const pick = (it) => { onPick(it); input.value = ""; box.hidden = true; if (msg) msg.textContent = ""; input.focus(); };
  const render = () => {
    const v = normSkill(input.value);
    if (!v) { box.hidden = true; items = []; return; }
    const vocab = S.skill_vocabulary;
    const hits = vocab.filter((x) => x.skill.includes(v) || (x.description || "").toLowerCase().includes(v.replace(/-/g, " ")))
      .sort((a, b) => (b.skill.startsWith(v) - a.skill.startsWith(v)) || a.skill.localeCompare(b.skill)).slice(0, 8);
    items = hits.map((x) => ({ skill: x.skill }));
    if (!vocab.some((x) => x.skill === v)) items.push({ skill: v, new: true });
    if (active >= items.length || (active >= 0 && items[active].new && hits.length)) active = hits.length ? 0 : -1;
    if (active < 0 && hits.length) active = 0;
    box.innerHTML = (hits.length ? "" : `<div class="sk-none">Not on the list.</div>`) + items.map((it, i) => `<button type="button" role="option" data-i="${i}" class="${i === active ? "on " : ""}${it.new ? "new" : ""}">${it.new ? `+ Add new skill “${esc(it.skill)}”` : esc(it.skill)}</button>`).join("");
    box.querySelectorAll("[data-i]").forEach((b) => { b.onmousedown = (e) => e.preventDefault(); b.onclick = () => pick(items[+b.dataset.i]); });
    box.hidden = false;
  };
  input.oninput = () => { active = -1; render(); if (msg) msg.textContent = ""; };
  input.onfocus = render;
  input.onblur = () => setTimeout(() => (box.hidden = true), 100);
  input.onkeydown = (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (!items.length) return; active = (active + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length; render(); }
    else if (e.key === "Escape") box.hidden = true;
    else if (e.key === "Enter") {
      e.preventDefault(); if (!input.value.trim()) return;
      if (active >= 0 && items[active]) pick(items[active]);
      else if (msg) msg.textContent = `"${normSkill(input.value)}" isn't on the skills list. Pick one from the list, or choose "Add new skill".`;
    }
  };
}
const unpicked = (input, msg) => {
  if (!input.value.trim()) return false;
  msg.textContent = `Pick "${input.value.trim()}" from the skills list, choose "Add new skill", or clear it.`; input.focus(); return true;
};
const chipText = (s) => `${esc(s.skill)}${s.new ? " <em>(new)</em>" : ""}${s.level ? " · " + s.level : ""}`;

function renderPrSkills() {
  $("#pr-skill-chips").innerHTML = prSkills.map((s, i) => `<span class="chip-x">${chipText(s)}<button type="button" data-rmp="${i}" aria-label="Remove ${esc(s.skill)}">×</button></span>`).join("");
  $("#pr-skill-chips").querySelectorAll("[data-rmp]").forEach((b) => (b.onclick = () => { prSkills.splice(+b.dataset.rmp, 1); renderPrSkills(); }));
}
skillPicker($("#pr-skill"), (it) => {
  prSkills = prSkills.filter((s) => s.skill !== it.skill).concat({ ...it, level: $("#pr-skill-level").value ? +$("#pr-skill-level").value : null });
  $("#pr-skill-level").value = ""; renderPrSkills();
}, $("#pr-msg"));
$("#pr-hours").oninput = () => ($("#pr-msg").textContent = "");
$("#nudge-go").onclick = () => tab("profile");
$("#profile-form").onsubmit = async (e) => {
  e.preventDefault(); if (unpicked($("#pr-skill"), $("#pr-msg"))) return;
  const hours = $("#pr-hours").value;
  if (hours === "" || +hours < 0 || +hours > 80) { $("#pr-msg").textContent = "Enter the hours per week you can give (0–80)."; return; }
  if (!prSkills.length) { $("#pr-msg").textContent = "Add at least one skill."; return; }
  const first = !profileDone();
  $("#pr-save").disabled = true;
  try {
    const p = await db.saveProfile(me, { hours_per_week: hours, availability_notes: $("#pr-avail").value.trim(), notes: $("#pr-notes").value.trim(), skills: prSkills });
    const fresh = await db.session(); S = fresh.tables;
    if (fresh.me.caps) S.capabilities = [...S.capabilities, ...fresh.me.caps.map((action) => ({ level: me.access_level, action }))];
    me.profile_completed_at = p.profile_completed_at; fillLists();
    if (first) tab("home"); else { renderProfile(); $("#pr-msg").textContent = ""; $("#pr-save").textContent = "Saved"; setTimeout(() => ($("#pr-save").textContent = "Save profile"), 1500); }
  } catch (x) { $("#pr-msg").textContent = "Couldn't save: " + x.message; }
  finally { $("#pr-save").disabled = false; }
};

// ---------- add / edit people ----------
let editing = null, pfSkills = [];
function openPerson(pid) {
  editing = pid || null;
  const p = pid ? person(pid) : {};
  $("#person-title").textContent = pid ? "Edit " + p.name : "Add person";
  $("#pf-name").value = p.name || ""; $("#pf-email").value = p.email || ""; $("#pf-level").value = p.access_level || "volunteer";
  $("#pf-hours").value = p.hours_per_week ?? ""; $("#pf-avail").value = p.availability_notes || ""; $("#pf-notes").value = p.notes || "";
  $("#dl-levels").innerHTML = opts(S.access_levels.sort((a, b) => b.rank - a.rank).map((l) => l.level));
  $("#pf-bodies").innerHTML = S.bodies.map((b) => {
    const m = S.memberships.find((m) => m.person_id === pid && m.body_id === b.id);
    return `<div class="body-row"><label class="inline"><input type="checkbox" data-body="${b.id}"${m ? " checked" : ""} /> ${esc(b.name)}</label>
      <input type="text" data-role="${b.id}" placeholder="Role" value="${esc(m?.role || "")}" />
      <select data-status="${b.id}"><option${m?.status !== "pending" ? " selected" : ""}>active</option><option${m?.status === "pending" ? " selected" : ""}>pending</option></select></div>`;
  }).join("");
  $("#pf-bodies").querySelectorAll("[data-role]").forEach((i) => (i.oninput = () => { if (i.value) $(`[data-body="${i.dataset.role}"]`).checked = true; }));
  pfSkills = S.skills.filter((s) => s.person_id === pid).map((s) => ({ skill: s.skill, level: s.level }));
  renderPfSkills();
  $("#pf-invite").checked = !pid; $("#pf-invite-label").textContent = pid ? "Email them a new sign-in link" : "Email them a sign-in link now";
  $("#pf-msg").textContent = ""; $("#person-dialog").showModal(); $("#pf-name").focus();
}
function renderPfSkills() {
  $("#pf-skill-chips").innerHTML = pfSkills.map((s, i) => `<span class="chip-x">${chipText(s)}<button type="button" data-rms="${i}" aria-label="Remove ${esc(s.skill)}">×</button></span>`).join("");
  $("#pf-skill-chips").querySelectorAll("[data-rms]").forEach((b) => (b.onclick = () => { pfSkills.splice(+b.dataset.rms, 1); renderPfSkills(); }));
}
skillPicker($("#pf-skill"), (it) => {
  pfSkills = pfSkills.filter((s) => s.skill !== it.skill).concat({ ...it, level: $("#pf-skill-level").value ? +$("#pf-skill-level").value : null });
  $("#pf-skill-level").value = ""; renderPfSkills();
}, $("#pf-msg"));
$("#add-person").onclick = () => openPerson(null);
$("#pf-cancel").onclick = () => $("#person-dialog").close();
["#pf-name", "#pf-email", "#pf-level"].forEach((s) => ($(s).oninput = () => ($("#pf-msg").textContent = "")));
$("#person-form").onsubmit = async (e) => {
  e.preventDefault(); if (unpicked($("#pf-skill"), $("#pf-msg"))) return;
  const name = $("#pf-name").value.trim(), email = $("#pf-email").value.trim(), level = $("#pf-level").value.trim() || "volunteer";
  if (!name) { $("#pf-msg").textContent = "Enter a name."; return; }
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { $("#pf-msg").textContent = "That email doesn't look right."; return; }
  if (!S.access_levels.some((l) => l.level === level)) { $("#pf-msg").textContent = "Access level must be one of: " + S.access_levels.map((l) => l.level).join(", ") + "."; return; }
  if ($("#pf-invite").checked && !email) { $("#pf-msg").textContent = "Add an email to send a sign-in link."; return; }
  const memberships = S.bodies.filter((b) => $(`[data-body="${b.id}"]`).checked)
    .map((b) => ({ body_id: b.id, role: $(`[data-role="${b.id}"]`).value.trim(), status: $(`[data-status="${b.id}"]`).value }));
  $("#pf-save").disabled = true;
  try {
    const r = await db.savePerson({ id: editing, person: { name, email: email || null, access_level: level, hours_per_week: $("#pf-hours").value,
      availability_notes: $("#pf-avail").value.trim(), notes: $("#pf-notes").value.trim() }, memberships, skills: pfSkills, invite: $("#pf-invite").checked });
    const fresh = await db.session(); S = fresh.tables;
    if (fresh.me.caps) S.capabilities = [...S.capabilities, ...fresh.me.caps.map((action) => ({ level: me.access_level, action }))];
    fillLists(); $("#person-dialog").close(); renderPeople();
    const inv = r.invited;
    if (inv) alert(inv.sent ? `Saved. Sign-in link emailed to ${email}.` : inv.devLink ? `Saved. No mail service here; their link: ${inv.devLink}` : "Saved, but the email didn't send. They can still request a link at /admin.");
  } catch (x) { $("#pf-msg").textContent = "Couldn't save: " + x.message; }
  finally { $("#pf-save").disabled = false; }
};

// ---------- feedback ----------
$("#fb-open").onclick = () => { $("#fb-body").value = ""; $("#fb-msg").textContent = ""; $("#fb-dialog").showModal(); };
$("#fb-cancel").onclick = () => $("#fb-dialog").close();
$("#fb-body").oninput = () => ($("#fb-msg").textContent = "");
$("#fb-form").onsubmit = async (e) => {
  e.preventDefault();
  const body = $("#fb-body").value.trim();
  if (!body) { $("#fb-msg").textContent = "Write something first."; return; }
  try {
    const r = await db.insert("messages", { kind: "feedback", body, title: location.hash.slice(1) || "home" });
    S.messages.push(r);
    $("#fb-dialog").close(); if (location.hash === "#home" || !location.hash) renderHome();
  } catch (x) { $("#fb-msg").textContent = "Couldn't send: " + x.message; }
};

// notes: one conversation per person. Closed, it shows the latest message from each side; click to read the thread and reply.
function renderNotes() {
  const threads = new Map();
  for (const m of msgs("note", (m) => m.sender_id === me.id || m.recipient_id === me.id)) {
    const who = m.sender_id === me.id ? m.recipient_id : m.sender_id;
    if (!threads.has(who)) threads.set(who, []);
    threads.get(who).push(m);
  }
  const list = [...threads].map(([who, ms]) => ({ who, ms, last: ms[ms.length - 1], unread: ms.filter((m) => m.recipient_id === me.id && !m.read_at) }))
    .sort((a, b) => (b.last.created_at > a.last.created_at ? 1 : -1));
  const body = (m) => esc(m.body).replace(/\n/g, "<br>");
  const ctx = (m) => { const p = m.project_id && S.projects.find((x) => x.id === m.project_id); return p ? ` · re ${esc(p.name)}` : ""; };
  const line = (m) => `<div class="nt-msg${m.sender_id === me.id ? " mine" : ""}"><div class="meta">${m.sender_id === me.id ? "You" : esc(nameOf(m.sender_id))} · ${fmt(m.created_at)}${ctx(m)}</div><div>${body(m)}</div></div>`;
  $("#inbox").innerHTML = list.map(({ who, ms, unread }) => {
    const open = openThread === who;
    const latest = [ms.findLast((m) => m.sender_id === who), ms.findLast((m) => m.sender_id === me.id)].filter(Boolean).sort((a, b) => (a.created_at > b.created_at ? 1 : -1));
    return `<div class="card thread${unread.length && !open ? " unread" : ""}">
      <button class="nt-head" data-thread="${esc(who)}" aria-expanded="${open}"><strong>${esc(nameOf(who))}</strong>
        <span class="meta">${ms.length} note${ms.length === 1 ? "" : "s"}${unread.length ? ` · ${unread.length} new` : ""}</span><span class="caret">${open ? "▾" : "▸"}</span></button>
      ${(open ? ms : latest).map(line).join("")}
      ${open ? `<form class="nt-reply" data-reply="${esc(who)}"><textarea name="body" rows="2" placeholder="Reply to ${esc(nameOf(who))}" required></textarea><button class="small">Send</button><span class="err"></span></form>` : ""}
    </div>`;
  }).join("") || `<p class="muted">No notes. Write one from someone's card under People.</p>`;
  $("#inbox").querySelectorAll("[data-thread]").forEach((b) => (b.onclick = () => {
    const who = b.dataset.thread; openThread = openThread === who ? null : who;
    if (openThread) { const now = new Date().toISOString(); threads.get(who).filter((m) => m.recipient_id === me.id && !m.read_at).forEach((m) => { db.update("messages", { id: m.id }, { read_at: now }); m.read_at = now; }); }
    renderNotes();
    if (openThread) $("#inbox").querySelector(`[data-reply="${CSS.escape(who)}"] textarea`)?.focus();
  }));
  $("#inbox").querySelectorAll("[data-reply]").forEach((f) => (f.onsubmit = async (e) => {
    e.preventDefault();
    const text = f.body.value.trim(); if (!text) return;
    try { S.messages.push(await db.insert("messages", { kind: "note", recipient_id: f.dataset.reply, body: text })); renderNotes(); }
    catch (x) { f.querySelector(".err").textContent = "Couldn't send: " + x.message; }
  }));
}

function openNote(pid) {
  noteTo = pid; $("#note-to").textContent = "Note to " + nameOf(pid);
  $("#note-body").value = ""; $("#note-msg").textContent = ""; $("#note-dialog").showModal();
}
$("#note-body").oninput = () => ($("#note-msg").textContent = "");
$("#note-send").onclick = async (e) => {
  e.preventDefault();
  const body = $("#note-body").value.trim();
  if (!body) { $("#note-msg").textContent = "Write something first."; $("#note-msg").className = "err"; return; }
  try {
    const r = await db.insert("messages", { kind: "note", recipient_id: noteTo, body });
    S.messages.push(r); $("#note-dialog").close(); openThread = noteTo;
  } catch (err) { $("#note-msg").textContent = "Couldn't send: " + err.message; $("#note-msg").className = "err"; }
};

// ---------- funding ----------
// opportunities (calls and other funding) and matches: which project an opportunity could fund
const OPP_TYPES = ["grant", "appropriation", "donor_advised", "partnership", "other"];
const OPP_STAGES = ["watching", "pursuing", "submitted", "awarded", "declined", "passed"];
const OPP_VIEWS = { open: ["watching", "pursuing", "submitted"], awarded: ["awarded"], closed: ["declined", "passed"], all: OPP_STAGES };
let oppFilter = "open";
const oppName = (o) => o ? o.funder + (o.program ? ", " + o.program : "") : "—";
const day10 = (d) => (d ? String(d).slice(0, 10) : "");
function renderFunding() {
  const opps = S.opportunities ||= [], ms = S.matches ||= [];
  $("#opp-form").type.innerHTML = OPP_TYPES.map((t) => `<option value="${t}">${label(t)}</option>`).join("");
  const fundable = S.projects.filter((p) => !p.is_template && p.status !== "archived" && !/^Grant: /.test(p.name));
  $("#dl-fundable").innerHTML = fundable.map((p) => `<option value="${esc(p.name)}">`).join("");
  $("#opp-filters").innerHTML = Object.entries(OPP_VIEWS).map(([k, st]) => `<button class="chip${k === oppFilter ? " on" : ""}" data-of="${k}">${k} (${opps.filter((o) => st.includes(o.stage)).length})</button>`).join("");
  $("#opp-filters").querySelectorAll("[data-of]").forEach((b) => (b.onclick = () => { oppFilter = b.dataset.of; renderFunding(); }));
  const list = opps.filter((o) => OPP_VIEWS[oppFilter].includes(o.stage))
    .sort((a, b) => (day10(a.deadline) || "9") < (day10(b.deadline) || "9") ? -1 : (day10(a.deadline) || "9") > (day10(b.deadline) || "9") ? 1 : a.funder.localeCompare(b.funder));
  $("#opp-list").innerHTML = list.map((o) => {
    const mine = ms.filter((m) => m.opportunity_id === o.id);
    const when = o.deadline ? `deadline ${fmt(day10(o.deadline) + "T12:00")}` : o.deadline_note || "no deadline set";
    const matchRows = mine.map((m) => {
      const p = S.projects.find((x) => x.id === m.project_id), app = m.application_id && S.projects.find((x) => x.id === m.application_id);
      const at = app ? S.tasks.filter((t) => t.project_id === app.id) : [];
      return `<div class="match"><div><strong>${esc(p?.name || "(project not visible)")}</strong>${m.fit ? ` <span class="muted">· ${esc(m.fit)}</span>` : ""}
        ${app ? `<div class="muted">Application: ${esc(app.name)} · ${at.filter((t) => t.status === "done").length}/${at.length} done</div>` : m.application_id ? `<div class="muted">Application started</div>` : ""}</div>
        <div class="tctl">${m.application_id ? "" : `<button class="small" data-pursue="${m.id}">Pursue</button>`}<button class="small ghost" data-unmatch="${m.id}" aria-label="Remove match">×</button></div></div>`;
    }).join("");
    return `<div class="card opp"><div class="meta">${esc(label(o.type))}${o.amount ? " · " + esc(o.amount) : ""} · ${esc(when)}${o.needs_loi ? " · letter of intent first" : ""}${o.needs_sam ? " · SAM.gov required" : ""}</div>
      <div class="opp-head"><h3>${esc(oppName(o))}</h3><select data-stage="${o.id}" aria-label="Stage">${OPP_STAGES.map((s) => `<option${s === o.stage ? " selected" : ""}>${s}</option>`).join("")}</select></div>
      ${o.eligibility ? `<div class="muted">Eligibility: ${esc(o.eligibility)}</div>` : ""}${o.notes ? `<div>${esc(o.notes)}</div>` : ""}
      ${o.url ? `<div><a href="${esc(o.url)}" target="_blank" rel="noopener">The call</a></div>` : ""}
      <div class="matches"><h4>Projects it could fund</h4>${matchRows || `<p class="muted">None matched yet.</p>`}
        <form class="match-form" data-opp="${o.id}"><input name="project" list="dl-fundable" placeholder="Match a project" required /><input name="fit" placeholder="Why it fits (optional)" /><button class="small">Match</button><span class="field-err" aria-live="polite"></span></form></div>
      <details><summary>Edit</summary><form class="opp-grid" data-oppedit="${o.id}">
        <input name="funder" value="${esc(o.funder)}" required /><input name="program" value="${esc(o.program || "")}" placeholder="Program or call" />
        <select name="type">${OPP_TYPES.map((t) => `<option value="${t}"${t === o.type ? " selected" : ""}>${label(t)}</option>`).join("")}</select><input name="amount" value="${esc(o.amount || "")}" placeholder="Amount" />
        <label>Deadline<input name="deadline" type="date" value="${day10(o.deadline)}" /></label><input name="deadline_note" value="${esc(o.deadline_note || "")}" placeholder="Timing" />
        <input name="url" type="url" value="${esc(o.url || "")}" placeholder="Link" /><input name="eligibility" value="${esc(o.eligibility || "")}" placeholder="Eligibility" />
        <label class="inline"><input type="checkbox" name="needs_loi"${o.needs_loi ? " checked" : ""} /> Letter of intent first</label><label class="inline"><input type="checkbox" name="needs_sam"${o.needs_sam ? " checked" : ""} /> Needs SAM.gov (federal money)</label>
        <textarea name="notes" rows="2" style="grid-column:1/-1">${esc(o.notes || "")}</textarea>
        <div class="row-end" style="grid-column:1/-1"><span class="field-err" aria-live="polite"></span><button type="button" class="small ghost" data-oppdel="${o.id}">Delete</button><button class="small">Save</button></div></form></details></div>`;
  }).join("") || `<p class="muted">Nothing here.</p>`;
  const root = $("#opp-list");
  root.querySelectorAll("[data-stage]").forEach((s) => (s.onchange = async () => {
    try { await db.update("opportunities", { id: s.dataset.stage }, { stage: s.value }); S.opportunities.find((o) => o.id === s.dataset.stage).stage = s.value; renderFunding(); }
    catch (x) { alert("Couldn't change stage: " + x.message); }
  }));
  root.querySelectorAll("form[data-opp]").forEach((f) => (f.onsubmit = async (e) => {
    e.preventDefault(); const err = f.querySelector(".field-err");
    const p = fundable.find((x) => x.name.toLowerCase() === f.project.value.trim().toLowerCase());
    if (!p) { err.textContent = "Pick a project from the list."; return; }
    if (ms.some((m) => m.opportunity_id === f.dataset.opp && m.project_id === p.id)) { err.textContent = "Already matched."; return; }
    try { S.matches.push(await db.insert("matches", { opportunity_id: f.dataset.opp, project_id: p.id, fit: f.fit.value.trim() || null })); renderFunding(); }
    catch (x) { err.textContent = "Couldn't match: " + x.message; }
  }));
  root.querySelectorAll("[data-unmatch]").forEach((b) => (b.onclick = async () => {
    const m = ms.find((x) => x.id === b.dataset.unmatch);
    if (!confirm(`Remove the match with "${S.projects.find((p) => p.id === m.project_id)?.name || "this project"}"?${m.application_id ? " The application project stays." : ""}`)) return;
    try { await db.remove("matches", m.id); S.matches = ms.filter((x) => x.id !== m.id); renderFunding(); } catch (x) { alert("Couldn't remove: " + x.message); }
  }));
  root.querySelectorAll("[data-pursue]").forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    try {
      const r = await db.pursue({ id: b.dataset.pursue });
      const { tasks = [], ...proj } = r.project; S.projects.push(proj); S.tasks.push(...tasks);
      Object.assign(S.matches.find((m) => m.id === r.match.id), r.match); Object.assign(S.opportunities.find((o) => o.id === r.opportunity.id), r.opportunity);
      renderFunding();
    } catch (x) { b.disabled = false; alert("Couldn't start the application: " + x.message); }
  }));
  const fields = (f) => ({ funder: f.funder.value.trim(), program: f.program.value.trim() || null, type: f.type.value, amount: f.amount.value.trim() || null,
    deadline: f.deadline.value || null, deadline_note: f.deadline_note.value.trim() || null, url: f.url.value.trim() || null, eligibility: f.eligibility.value.trim() || null, needs_loi: f.needs_loi.checked, needs_sam: f.needs_sam.checked, notes: f.notes.value.trim() || null });
  root.querySelectorAll("form[data-oppedit]").forEach((f) => (f.onsubmit = async (e) => {
    e.preventDefault(); const id = f.dataset.oppedit, patch = fields(f);
    try { await db.update("opportunities", { id }, patch); Object.assign(S.opportunities.find((o) => o.id === id), patch); renderFunding(); }
    catch (x) { f.querySelector(".field-err").textContent = "Couldn't save: " + x.message; }
  }));
  root.querySelectorAll("[data-oppdel]").forEach((b) => (b.onclick = async () => {
    const o = opps.find((x) => x.id === b.dataset.oppdel);
    if (!confirm(`Delete "${oppName(o)}" and its matches? Application projects already started stay.`)) return;
    try { await db.remove("opportunities", o.id); S.opportunities = opps.filter((x) => x.id !== o.id); S.matches = ms.filter((m) => m.opportunity_id !== o.id); renderFunding(); }
    catch (x) { alert("Couldn't delete: " + x.message); }
  }));
  $("#opp-form").onsubmit = async (e) => {
    e.preventDefault(); const f = e.target;
    try { S.opportunities.push(await db.insert("opportunities", { ...fields(f), stage: "watching" })); f.reset(); $("#opp-add").open = false; oppFilter = "open"; renderFunding(); }
    catch (x) { f.querySelector(".field-err").textContent = "Couldn't add: " + x.message; }
  };
}

// ---------- paperwork ----------
// staff and up; anyone else only sees documents they're asked to sign (the server filters the list too)
const seesPaperwork = () => staffUp() || can("document.view") || (S.documents || []).some((d) => (d.signer_ids || []).includes(me.id));
function renderPaperwork() {
  renderSigners();
  const docs = [...S.documents].sort((a, b) => (b.created_at > a.created_at ? 1 : -1));
  $("#doc-list").innerHTML = docs.map((d) => {
    const needsMe = d.status === "to_sign" && (d.signer_ids || []).includes(me.id);
    const signers = (d.signer_ids || []).map(nameOf).join(", ");
    return `<div class="doc"><div><div class="nm">${esc(d.title)} <span class="pill ${cls(d.status)}">${esc(label(d.status))}</span>${needsMe ? ` <strong class="err">needs your signature</strong>` : ""}</div>
      <div class="muted">${esc(nameOf(d.uploaded_by))} · ${fmt(d.created_at)}${signers ? " · signers: " + esc(signers) : ""}</div></div>
      <button class="small ghost" data-doc="${d.id}">Download</button></div>`;
  }).join("") || `<p class="muted">No paperwork yet.</p>`;
  $("#doc-list").querySelectorAll("[data-doc]").forEach((b) => (b.onclick = () => db.download({ id: b.dataset.doc })));
}
const signers = [];
function renderSigners() {
  $("#signer-chips").innerHTML = signers.map((id) => `<span class="chip-x">${esc(nameOf(id))}<button type="button" data-rm="${id}" aria-label="Remove ${esc(nameOf(id))}">×</button></span>`).join("");
  $("#signer-chips").querySelectorAll("[data-rm]").forEach((b) => (b.onclick = () => { signers.splice(signers.indexOf(b.dataset.rm), 1); renderSigners(); }));
}
function addSigner() {
  const v = $("#doc-signer").value; if (!v.trim()) return true;
  const p = byName(v);
  if (!p) { $("#doc-msg").textContent = `"${v}" isn't in the directory. Pick a name from the list.`; return false; }
  if (!signers.includes(p.id)) signers.push(p.id);
  $("#doc-signer").value = ""; $("#doc-msg").textContent = ""; renderSigners(); return true;
}
$("#doc-signer").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); addSigner(); } };
$("#doc-signer").onchange = () => { if (byName($("#doc-signer").value)) addSigner(); };
$("#doc-form").onsubmit = async (e) => {
  e.preventDefault();
  const file = $("#doc-file").files[0]; if (!file) return;
  if (!addSigner()) return;
  try {
    $("#doc-msg").textContent = "Uploading…";
    if (file.size > 4.5 * 1024 * 1024) { $("#doc-msg").textContent = "File too large: the limit is 4.5 MB."; return; }
    const r = await db.upload(file, { title: $("#doc-title").value, status: slug($("#doc-status").value) || "reference", signer_ids: signers.slice() }, me);
    S.documents.push(r); e.target.reset(); signers.length = 0; $("#doc-msg").textContent = "Uploaded."; renderPaperwork();
  } catch (err) { $("#doc-msg").textContent = "Upload failed: " + err.message; }
};

boot();
