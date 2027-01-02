// Genesis members portal. Static page; data and permissions live behind /api (Vercel functions + Neon Postgres).
// Served locally without the API, it runs on demo data (admin/demo-data.js, not committed).
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (d) => (d ? new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");

let db, me, S = {};          // data layer, current person, state
let bodyView = "board", skillFilter = null, projFilter = "all", noteTo = null;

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
      const r = { id: uid(), created_at: new Date().toISOString(), ...row }; (T[t] ||= []).push(r);
      if (t === "projects" && extra.template_id) {
        const start = new Date();
        r.tasks = T.workflow_steps.filter((s) => s.template_id === extra.template_id).sort((a, b) => a.position - b.position).map((s) => {
          const due = s.due_offset_days == null ? null : new Date(start.getTime() + s.due_offset_days * 864e5).toISOString().slice(0, 10);
          const task = { id: uid(), project_id: r.id, description: s.description, skill: s.skill, hours_per_week: s.hours_per_week, due, status: "open" };
          T.tasks.push(task); return task;
        });
      }
      return structuredClone(r);
    },
    remove: async (t, id) => { T[t] = (T[t] || []).filter((r) => r.id !== id); },
    update: async (t, m, patch) => { (T[t] || []).filter((r) => match(r, m)).forEach((r) => Object.assign(r, patch)); },
    upload: async (file, meta, me) => {
      const r = { id: uid(), created_at: new Date().toISOString(), uploaded_by: me.id, ...meta };
      files[r.id] = file; (T.documents ||= []).push(r); return r;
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
    if (new URLSearchParams(location.search).get("login") === "expired") $("#login-msg").textContent = "That link has expired or was already used. Request a new one.";
    return;
  }
  S = sess.tables; me = sess.me;
  if (sess.me.caps) S.capabilities = [...S.capabilities, ...sess.me.caps.map((action) => ({ level: me.access_level, action }))];
  whoBar(me.name + (db.demo ? " (demo)" : ""));
  document.querySelectorAll("[data-cap]").forEach((e) => (e.hidden = !can(e.dataset.cap)));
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
  if (!["home", "projects", "people", "paperwork", "profile"].includes(name)) name = "home";
  location.hash = name;
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
  show("#view-" + name);
  ({ home: renderHome, projects: renderProjects, people: renderPeople, paperwork: renderPaperwork, profile: renderProfile })[name]();
}
document.querySelectorAll("#tabs button").forEach((b) => (b.onclick = () => tab(b.dataset.tab)));
// tiered permissions: admins can do everything; other tiers get what `capabilities` lists
const isAdmin = () => ["owner", "admin"].includes(me?.access_level);
const can = (act) => act === "people.edit" ? me?.access_level === "owner" : isAdmin() || S.capabilities.some((c) => c.level === me?.access_level && c.action === act);
const slug = (v) => v.trim().toLowerCase().replace(/\s+/g, "_");
const cls = (v) => String(v || "").replace(/\W+/g, "_");
const label = (v) => String(v || "").replace(/_/g, " ");
const PROJECT_STATUSES = ["proposed", "idea", "scoped", "pitched", "funded", "active", "done", "declined"];
const opts = (vals) => vals.map((v) => `<option value="${esc(v)}">`).join("");
function fillLists() {
  $("#dl-people").innerHTML = opts(S.people.map((p) => p.name));
  $("#dl-skills").innerHTML = opts(S.skill_vocabulary.map((v) => v.skill));
  $("#dl-templates").innerHTML = opts((S.workflow_templates || []).map((t) => t.name));
  $("#dl-status").innerHTML = opts([...new Set([...PROJECT_STATUSES, ...S.projects.map((p) => p.status)])]);
}
const byName = (n) => S.people.find((p) => p.name.toLowerCase() === n.trim().toLowerCase());
const person = (id) => S.people.find((p) => p.id === id);
const nameOf = (id) => person(id)?.name || "—";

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
  const anns = [...S.announcements].sort((a, b) => (b.pinned - a.pinned) || (b.created_at > a.created_at ? 1 : -1));
  $("#ann-list").innerHTML = anns.map((a) => `<div class="card${a.pinned ? " pinned" : ""}"><div class="meta">${a.pinned ? "PINNED · " : ""}${esc(nameOf(a.author_id))} · ${fmt(a.created_at)}</div><h3>${esc(a.title)}</h3><div>${esc(a.body).replace(/\n/g, "<br>")}</div></div>`).join("") || `<p class="muted">No announcements yet.</p>`;

  const inbox = S.messages.filter((m) => m.recipient_id === me.id).sort((a, b) => (b.created_at > a.created_at ? 1 : -1));
  $("#inbox").innerHTML = inbox.map((m) => `<div class="card${m.read_at ? "" : " unread"}"><div class="meta">From ${esc(nameOf(m.sender_id))} · ${fmt(m.created_at)}</div><div>${esc(m.body).replace(/\n/g, "<br>")}</div><div><button class="small ghost" data-reply="${esc(m.sender_id)}">Reply</button></div></div>`).join("") || `<p class="muted">No notes.</p>`;
  $("#inbox").querySelectorAll("[data-reply]").forEach((b) => (b.onclick = () => openNote(b.dataset.reply)));
  const unread = inbox.filter((m) => !m.read_at);
  if (unread.length) { const now = new Date().toISOString(); unread.forEach((m) => { db.update("messages", { id: m.id }, { read_at: now }); m.read_at = now; }); }

  const fb = S.feedback || [];
  $("#fb-admin").hidden = !isAdmin() || !fb.length;
  $("#fb-list").innerHTML = fb.map((f) => `<div class="card${f.status === "new" ? " unread" : ""}"><div class="meta">${esc(nameOf(f.person_id))} · ${fmt(f.created_at)} · on ${esc(f.page || "")}</div>
    <div>${esc(f.body).replace(/\n/g, "<br>")}</div>${f.status === "new" ? `<div><button class="small ghost" data-fbdone="${f.id}">Mark handled</button></div>` : `<div class="meta">${esc(f.status)}</div>`}</div>`).join("");
  $("#fb-list").querySelectorAll("[data-fbdone]").forEach((b) => (b.onclick = async () => {
    await db.update("feedback", { id: b.dataset.fbdone }, { status: "handled" });
    S.feedback.find((f) => f.id === b.dataset.fbdone).status = "handled"; renderHome();
  }));

  const mine = S.tasks.filter((t) => t.assignee_id === me.id && t.status !== "done");
  $("#my-tasks").innerHTML = mine.map((t) => taskRow(t, true)).join("") || `<p class="muted">Nothing assigned.</p>`;
  wireTaskSelects($("#my-tasks"));
}

$("#ann-form").onsubmit = async (e) => {
  e.preventDefault();
  const r = await db.insert("announcements", { title: $("#ann-title").value, body: $("#ann-body").value, pinned: $("#ann-pin").checked, author_id: me.id });
  S.announcements.push(r); e.target.reset(); renderHome();
};

// ---------- projects ----------
function taskRow(t, showProject) {
  const canEdit = can("task.edit_any") || t.assignee_id === me.id;
  const proj = showProject ? ` <span class="muted">· ${esc(S.projects.find((p) => p.id === t.project_id)?.name || "")}</span>` : "";
  const status = canEdit
    ? `<input data-task="${t.id}" list="dl-taskstatus" value="${esc(label(t.status))}" aria-label="Task status" />`
    : `<span class="pill ${cls(t.status)}">${esc(label(t.status))}</span>`;
  const meta = [t.skill, t.hours_per_week && `${t.hours_per_week} h/wk`, t.weeks && `${t.weeks} wk`, t.due && `due ${fmt(t.due + "T12:00")}`, t.assignee_id ? nameOf(t.assignee_id) : "unassigned"].filter(Boolean).join(" · ");
  return `<div class="task"><div>${esc(t.description)}${proj}<div class="muted">${esc(meta)}</div></div>${status}</div>`;
}
function wireTaskSelects(root) {
  root.querySelectorAll("[data-task]").forEach((s) => (s.onchange = async () => {
    const v = slug(s.value); if (!v) return;
    await db.update("tasks", { id: s.dataset.task }, { status: v });
    S.tasks.find((t) => t.id === s.dataset.task).status = v;
  }));
}
function renderProjects() {
  const kinds = ["all", ...new Set(["research", "operations", ...S.projects.map((p) => p.kind)])];
  $("#proj-filters").innerHTML = kinds.map((k) => `<button class="chip${k === projFilter ? " on" : ""}" data-k="${k}">${k}</button>`).join("");
  $("#proj-filters").querySelectorAll("button").forEach((b) => (b.onclick = () => { projFilter = b.dataset.k; renderProjects(); }));
  const list = S.projects.filter((p) => projFilter === "all" || p.kind === projFilter);
  $("#proj-list").innerHTML = list.map((p) => {
    const tasks = S.tasks.filter((t) => t.project_id === p.id);
    const hrs = tasks.filter((t) => t.status !== "done").reduce((a, t) => a + (+t.hours_per_week || 0), 0);
    return `<div class="card"><div class="meta">${esc(p.kind)} · owner ${esc(nameOf(p.owner_id))}${hrs ? ` · ${hrs} h/wk open` : ""}</div>
      <h3>${esc(p.name)} <span class="pill ${cls(p.status)}">${esc(label(p.status))}</span>
        ${p.status === "proposed" && can("project.edit") ? `<button class="small" data-approve="${p.id}">Approve</button>` : ""}</h3>
      ${p.description ? `<div>${esc(p.description)}</div>` : ""}
      <div>${tasks.map((t) => taskRow(t)).join("")}</div>
      ${can("task.create") ? taskForm(p.id) : ""}</div>`;
  }).join("") || `<p class="muted">No projects yet.</p>`;
  wireTaskSelects($("#proj-list"));
  $("#proj-list").querySelectorAll("form[data-proj]").forEach((f) => (f.onsubmit = addTask));
  $("#proj-list").querySelectorAll("input[name=skill]").forEach((s) => { s.oninput = () => suggest(s.form); suggest(s.form); });
  $("#proj-list").querySelectorAll("[data-approve]").forEach((b) => (b.onclick = async () => {
    await db.update("projects", { id: b.dataset.approve }, { status: "idea" });
    S.projects.find((p) => p.id === b.dataset.approve).status = "idea"; renderProjects();
  }));
  renderTemplates();
  const full = can("project.create");
  $("#proj-status").hidden = !full;
  $("#proj-note").textContent = full ? "" : "Your project goes in as a proposal. An admin approves it before it joins the agenda.";
  $("#proj-submit").textContent = full ? "Add project" : "Propose project";
}
function renderTemplates() {
  if (!can("workflow.edit")) return;
  const tpls = [...(S.workflow_templates || [])].sort((a, b) => a.name.localeCompare(b.name));
  $("#tpl-list").innerHTML = tpls.map((t) => {
    const steps = (S.workflow_steps || []).filter((s) => s.template_id === t.id).sort((a, b) => a.position - b.position);
    return `<div class="card"><h3>${esc(t.name)}</h3>${t.description ? `<div class="muted">${esc(t.description)}</div>` : ""}
      <div>${steps.map((s, i) => `<div class="step"><span class="n">${i + 1}</span><span>${esc(s.description)}</span>
        <span class="muted">${[s.skill, s.due_offset_days != null && `day ${s.due_offset_days}`].filter(Boolean).join(" · ")}</span>
        <button data-rmstep="${s.id}" aria-label="Delete step">×</button></div>`).join("") || `<p class="muted">No steps yet.</p>`}</div>
      <form class="step-form" data-tpl="${t.id}"><input name="description" placeholder="New step" required />
        <input name="skill" list="dl-skills" placeholder="Skill" /><input name="offset" type="number" min="0" placeholder="Day" title="Days after the project starts" />
        <button class="small">Add step</button><span class="field-err" style="grid-column:1/-1" aria-live="polite"></span></form></div>`;
  }).join("");
  $("#tpl-list").querySelectorAll("[data-rmstep]").forEach((b) => (b.onclick = async () => {
    await db.remove("workflow_steps", b.dataset.rmstep);
    S.workflow_steps = S.workflow_steps.filter((s) => s.id !== b.dataset.rmstep); renderTemplates();
  }));
  $("#tpl-list").querySelectorAll("form[data-tpl]").forEach((f) => (f.onsubmit = async (e) => {
    e.preventDefault(); const err = f.querySelector(".field-err");
    const skill = f.skill.value.trim() ? slug(f.skill.value).replace(/_/g, "-") : null;
    if (skill && !S.skill_vocabulary.some((v) => v.skill === skill)) { err.textContent = `"${skill}" isn't a listed skill. Pick one from the list.`; return; }
    const pos = Math.max(-1, ...(S.workflow_steps || []).filter((s) => s.template_id === f.dataset.tpl).map((s) => s.position)) + 1;
    try {
      const r = await db.insert("workflow_steps", { template_id: f.dataset.tpl, position: pos, description: f.description.value.trim(), skill,
        due_offset_days: f.offset.value === "" ? null : +f.offset.value });
      (S.workflow_steps ||= []).push(r); renderTemplates();
    } catch (x) { err.textContent = "Couldn't add: " + x.message; }
  }));
}
$("#tpl-form").onsubmit = async (e) => {
  e.preventDefault();
  try {
    const r = await db.insert("workflow_templates", { name: $("#tpl-name").value.trim(), description: $("#tpl-desc").value.trim() || null });
    (S.workflow_templates ||= []).push(r); e.target.reset(); fillLists(); renderTemplates();
  } catch (x) { alert("Couldn't add template: " + x.message); }
};

function taskForm(pid) {
  return `<form data-proj="${pid}" style="display:grid;grid-template-columns:2fr 1.1fr .6fr .6fr 1.4fr auto;gap:6px;margin-top:8px">
    <input name="description" placeholder="New task" required />
    <input name="skill" list="dl-skills" placeholder="Skill: pick or type" />
    <input name="hours" type="number" min="0" step="0.5" placeholder="h/wk" /><input name="weeks" type="number" min="0" placeholder="wks" />
    <input name="assignee" list="dl-asg-${pid}" placeholder="Assignee: pick or type" /><datalist id="dl-asg-${pid}"></datalist>
    <button class="small">Add</button><span class="field-err" style="grid-column:1/-1" aria-live="polite"></span></form>`;
}
// committed hours = open tasks assigned to the person
const committed = (pid) => S.tasks.filter((t) => t.assignee_id === pid && t.status !== "done").reduce((a, t) => a + (+t.hours_per_week || 0), 0);
function suggest(form) {
  const skill = slug(form.skill.value).replace(/_/g, "-");
  const ranked = S.people.map((p) => {
    const sk = S.skills.find((s) => s.person_id === p.id && s.skill === skill);
    const free = p.hours_per_week == null ? null : p.hours_per_week - committed(p.id);
    return { p, sk, free };
  }).sort((a, b) => (!!b.sk - !!a.sk) || ((b.sk?.level || 0) - (a.sk?.level || 0)) || ((b.free ?? -1) - (a.free ?? -1)));
  form.querySelector("datalist").innerHTML = ranked.map(({ p, sk, free }) =>
    `<option value="${esc(p.name)}" label="${sk ? "has skill" + (sk.level ? " · level " + sk.level : "") : ""}${free != null ? ` · ${free} h free` : ""}">`).join("");
}
async function addTask(e) {
  e.preventDefault(); const f = e.target, err = f.querySelector(".field-err"); err.textContent = "";
  let skill = f.skill.value.trim() ? slug(f.skill.value).replace(/_/g, "-") : null;
  const who = f.assignee.value.trim() ? byName(f.assignee.value) : null;
  if (f.assignee.value.trim() && !who) { err.textContent = `"${f.assignee.value}" isn't in the directory. Pick a name from the list.`; return; }
  try {
    if (skill && !S.skill_vocabulary.some((v) => v.skill === skill)) {
      if (!can("skill.add")) { err.textContent = `"${skill}" isn't a listed skill. Pick one from the list.`; return; }
      S.skill_vocabulary.push(await db.insert("skill_vocabulary", { skill, description: null })); fillLists();
    }
    const r = await db.insert("tasks", { project_id: f.dataset.proj, description: f.description.value, skill,
      hours_per_week: f.hours.value ? +f.hours.value : null, weeks: f.weeks.value ? +f.weeks.value : null, assignee_id: who?.id || null, status: "open" });
    S.tasks.push(r); renderProjects();
  } catch (x) { err.textContent = "Couldn't add: " + x.message; }
}
$("#proj-form").onsubmit = async (e) => {
  e.preventDefault();
  const status = can("project.create") ? (slug($("#proj-status").value) || "idea") : "proposed";
  const tname = $("#proj-template").value.trim();
  const tpl = tname ? (S.workflow_templates || []).find((t) => t.name.toLowerCase() === tname.toLowerCase()) : null;
  if (tname && !tpl) { $("#proj-note").textContent = `No workflow template called "${tname}". Pick one from the list or leave it blank.`; return; }
  try {
    const r = await db.insert("projects", { name: $("#proj-name").value, kind: slug($("#proj-kind").value) || "research", status, description: $("#proj-desc").value, owner_id: me.id,
      start_date: tpl ? new Date().toISOString().slice(0, 10) : null }, tpl ? { template_id: tpl.id } : {});
    const tasks = r.tasks || []; delete r.tasks;
    S.projects.push(r); S.tasks.push(...tasks); e.target.reset(); fillLists(); renderProjects();
    if (tpl) $("#proj-note").textContent = `Created with ${tasks.length} tasks from "${tpl.name}".`;
  } catch (x) { $("#proj-note").textContent = "Couldn't add: " + x.message; }
};

// ---------- people ----------
function renderPeople() {
  const views = [...S.bodies.map((b) => ({ id: b.id, name: b.name, basis: b.basis })), { id: "skill", name: "By skill", basis: "Filter by a skill tag" }];
  $("#bodies").innerHTML = views.map((v) => {
    const ms = S.memberships.filter((m) => m.body_id === v.id), act = ms.filter((m) => m.status === "active").length, pend = ms.length - act;
    const count = v.id === "skill" ? v.basis : `${act} active${pend ? `, ${pend} pending` : ""}`;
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
  } else {
    rows = S.memberships.filter((m) => m.body_id === bodyView).map((m) => ({ p: person(m.person_id), role: m.role, status: m.status })).filter((r) => r.p);
    const known = rows.filter((r) => r.p.hours_per_week != null);
    $("#people-sum").textContent = `Known hours: ${known.reduce((a, r) => a + +r.p.hours_per_week, 0)} h/wk from ${known.length} of ${rows.length} people`;
  }
  $("#people-list").innerHTML = rows.map(({ p, role, status }) => {
    const other = S.memberships.filter((m) => m.person_id === p.id && m.body_id !== bodyView).map((m) => S.bodies.find((b) => b.id === m.body_id)?.name.toLowerCase());
    const tags = S.skills.filter((s) => s.person_id === p.id).map((s) => `<button class="tag${s.skill === skillFilter ? " on" : ""}" data-s="${esc(s.skill)}">${esc(s.skill)}${s.level ? " · " + s.level : ""}</button>`).join("") || `<span class="rl">skills not recorded</span>`;
    const free = p.hours_per_week == null ? "hours ?" : `${p.hours_per_week} h/wk · ${p.hours_per_week - committed(p.id)} free`;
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
function renderPrSkills() {
  $("#pr-skill-chips").innerHTML = prSkills.map((s, i) => `<span class="chip-x">${esc(s.skill)}${s.level ? " · " + s.level : ""}<button type="button" data-rmp="${i}" aria-label="Remove ${esc(s.skill)}">×</button></span>`).join("");
  $("#pr-skill-chips").querySelectorAll("[data-rmp]").forEach((b) => (b.onclick = () => { prSkills.splice(+b.dataset.rmp, 1); renderPrSkills(); }));
}
function addPrSkill() {
  const skill = $("#pr-skill").value.trim().toLowerCase().replace(/[\s_]+/g, "-"); if (!skill) return;
  prSkills = prSkills.filter((s) => s.skill !== skill).concat({ skill, level: $("#pr-skill-level").value ? +$("#pr-skill-level").value : null });
  $("#pr-skill").value = ""; $("#pr-skill-level").value = ""; $("#pr-msg").textContent = ""; renderPrSkills();
}
$("#pr-skill").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); addPrSkill(); } };
$("#pr-hours").oninput = () => ($("#pr-msg").textContent = "");
$("#nudge-go").onclick = () => tab("profile");
$("#profile-form").onsubmit = async (e) => {
  e.preventDefault(); addPrSkill();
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
  $("#pf-skill-chips").innerHTML = pfSkills.map((s, i) => `<span class="chip-x">${esc(s.skill)}${s.level ? " · " + s.level : ""}<button type="button" data-rms="${i}" aria-label="Remove ${esc(s.skill)}">×</button></span>`).join("");
  $("#pf-skill-chips").querySelectorAll("[data-rms]").forEach((b) => (b.onclick = () => { pfSkills.splice(+b.dataset.rms, 1); renderPfSkills(); }));
}
function addPfSkill() {
  const skill = $("#pf-skill").value.trim().toLowerCase().replace(/[\s_]+/g, "-"); if (!skill) return;
  pfSkills = pfSkills.filter((s) => s.skill !== skill).concat({ skill, level: $("#pf-skill-level").value ? +$("#pf-skill-level").value : null });
  $("#pf-skill").value = ""; $("#pf-skill-level").value = ""; renderPfSkills();
}
$("#pf-skill").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); addPfSkill(); } };
$("#add-person").onclick = () => openPerson(null);
$("#pf-cancel").onclick = () => $("#person-dialog").close();
["#pf-name", "#pf-email", "#pf-level"].forEach((s) => ($(s).oninput = () => ($("#pf-msg").textContent = "")));
$("#person-form").onsubmit = async (e) => {
  e.preventDefault(); addPfSkill();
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
    const r = await db.insert("feedback", { body, page: location.hash.slice(1) || "home" });
    if (isAdmin()) (S.feedback ||= []).unshift(r);
    $("#fb-dialog").close(); if (location.hash === "#home" || !location.hash) renderHome();
  } catch (x) { $("#fb-msg").textContent = "Couldn't send: " + x.message; }
};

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
    const r = await db.insert("messages", { sender_id: me.id, recipient_id: noteTo, body });
    S.messages.push(r); $("#note-dialog").close();
  } catch (err) { $("#note-msg").textContent = "Couldn't send: " + err.message; $("#note-msg").className = "err"; }
};

// ---------- paperwork ----------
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
