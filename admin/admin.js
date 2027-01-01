// Genesis members portal. Static page; data lives in Supabase (see supabase/schema.sql).
// With no Supabase settings in config.js, it runs on local demo data (admin/demo-data.js, not committed).

const cfg = window.GENESIS_CONFIG || {};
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
    email: async () => seed.people.find((p) => p.is_admin)?.email || "demo",
    all: async (t) => structuredClone(T[t] || []),
    insert: async (t, row) => { const r = { id: uid(), created_at: new Date().toISOString(), ...row }; (T[t] ||= []).push(r); return r; },
    update: async (t, m, patch) => { (T[t] || []).filter((r) => match(r, m)).forEach((r) => Object.assign(r, patch)); },
    upload: async (path, file) => { files[path] = file; },
    url: async (path) => (files[path] ? URL.createObjectURL(files[path]) : null),
    signOut: async () => location.reload(),
  };
}

async function supaDb() {
  const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
  const sb = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
  const ok = ({ data, error }) => { if (error) throw error; return data; };
  return {
    sb,
    email: async () => (await sb.auth.getSession()).data.session?.user?.email || null,
    all: async (t) => ok(await sb.from(t).select("*")),
    insert: async (t, row) => ok(await sb.from(t).insert(row).select().single()),
    update: async (t, m, patch) => { let q = sb.from(t).update(patch); for (const [k, v] of Object.entries(m)) q = q.eq(k, v); ok(await q); },
    upload: async (path, file) => ok(await sb.storage.from("paperwork").upload(path, file)),
    url: async (path) => ok(await sb.storage.from("paperwork").createSignedUrl(path, 300)).signedUrl,
    signOut: async () => { await sb.auth.signOut(); location.reload(); },
  };
}

// ---------- boot ----------
async function boot() {
  if (cfg.supabaseUrl && cfg.supabaseAnonKey) db = await supaDb();
  else if (window.GENESIS_DEMO) db = demoDb(window.GENESIS_DEMO);
  else { show("#login"); $("#login-msg").textContent = "The portal isn't connected to its database yet."; $("#login-form").hidden = true; return; }

  const email = await db.email();
  if (!email) { show("#login"); return; }
  await load();
  me = S.people.find((p) => (p.email || "").toLowerCase() === email.toLowerCase());
  if (!me) { show("#denied"); whoBar(email); return; }
  whoBar(me.name + (db.demo ? " (demo)" : ""));
  document.querySelectorAll(".admin-only").forEach((e) => (e.hidden = !me.is_admin));
  $("#tabs").hidden = false;
  tab(location.hash.slice(1) || "home");
}

async function load() {
  const names = ["people", "bodies", "memberships", "skills", "skill_vocabulary", "projects", "tasks", "announcements", "messages", "documents"];
  const rows = await Promise.all(names.map((t) => db.all(t).catch(() => [])));
  names.forEach((t, i) => (S[t] = rows[i]));
}

function show(sel) { document.querySelectorAll("main > section").forEach((s) => (s.hidden = true)); $(sel).hidden = false; }
function whoBar(label) {
  $("#who").innerHTML = `<span>${esc(label)}</span><button id="signout">Sign out</button>`;
  $("#signout").onclick = () => db.signOut();
}
function tab(name) {
  if (!["home", "projects", "people", "paperwork"].includes(name)) name = "home";
  location.hash = name;
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
  show("#view-" + name);
  ({ home: renderHome, projects: renderProjects, people: renderPeople, paperwork: renderPaperwork })[name]();
}
document.querySelectorAll("#tabs button").forEach((b) => (b.onclick = () => tab(b.dataset.tab)));
const person = (id) => S.people.find((p) => p.id === id);
const nameOf = (id) => person(id)?.name || "—";

// ---------- login ----------
$("#login-form").onsubmit = async (e) => {
  e.preventDefault();
  const email = $("#login-email").value.trim();
  const { error } = await db.sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + "/admin" } });
  $("#login-msg").textContent = error ? "Couldn't send the link: " + error.message : "Check your email for the sign-in link.";
};

// ---------- home ----------
function renderHome() {
  const anns = [...S.announcements].sort((a, b) => (b.pinned - a.pinned) || (b.created_at > a.created_at ? 1 : -1));
  $("#ann-list").innerHTML = anns.map((a) => `<div class="card${a.pinned ? " pinned" : ""}"><div class="meta">${a.pinned ? "PINNED · " : ""}${esc(nameOf(a.author_id))} · ${fmt(a.created_at)}</div><h3>${esc(a.title)}</h3><div>${esc(a.body).replace(/\n/g, "<br>")}</div></div>`).join("") || `<p class="muted">No announcements yet.</p>`;

  const inbox = S.messages.filter((m) => m.recipient_id === me.id).sort((a, b) => (b.created_at > a.created_at ? 1 : -1));
  $("#inbox").innerHTML = inbox.map((m) => `<div class="card${m.read_at ? "" : " unread"}"><div class="meta">From ${esc(nameOf(m.sender_id))} · ${fmt(m.created_at)}</div><div>${esc(m.body).replace(/\n/g, "<br>")}</div><div><button class="small ghost" data-reply="${esc(m.sender_id)}">Reply</button></div></div>`).join("") || `<p class="muted">No notes.</p>`;
  $("#inbox").querySelectorAll("[data-reply]").forEach((b) => (b.onclick = () => openNote(b.dataset.reply)));
  const unread = inbox.filter((m) => !m.read_at);
  if (unread.length) { const now = new Date().toISOString(); unread.forEach((m) => { db.update("messages", { id: m.id }, { read_at: now }); m.read_at = now; }); }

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
  const canEdit = me.is_admin || t.assignee_id === me.id;
  const proj = showProject ? ` <span class="muted">· ${esc(S.projects.find((p) => p.id === t.project_id)?.name || "")}</span>` : "";
  const status = canEdit
    ? `<select data-task="${t.id}">${["open", "in_progress", "done"].map((s) => `<option${s === t.status ? " selected" : ""}>${s}</option>`).join("")}</select>`
    : `<span class="pill ${t.status}">${t.status}</span>`;
  const meta = [t.skill, t.hours_per_week && `${t.hours_per_week} h/wk`, t.weeks && `${t.weeks} wk`, t.assignee_id ? nameOf(t.assignee_id) : "unassigned"].filter(Boolean).join(" · ");
  return `<div class="task"><div>${esc(t.description)}${proj}<div class="muted">${esc(meta)}</div></div>${status}</div>`;
}
function wireTaskSelects(root) {
  root.querySelectorAll("[data-task]").forEach((s) => (s.onchange = async () => {
    await db.update("tasks", { id: s.dataset.task }, { status: s.value });
    S.tasks.find((t) => t.id === s.dataset.task).status = s.value;
  }));
}
function renderProjects() {
  const kinds = ["all", "research", "operations", "workflow"];
  $("#proj-filters").innerHTML = kinds.map((k) => `<button class="chip${k === projFilter ? " on" : ""}" data-k="${k}">${k}</button>`).join("");
  $("#proj-filters").querySelectorAll("button").forEach((b) => (b.onclick = () => { projFilter = b.dataset.k; renderProjects(); }));
  const list = S.projects.filter((p) => projFilter === "all" || p.kind === projFilter);
  $("#proj-list").innerHTML = list.map((p) => {
    const tasks = S.tasks.filter((t) => t.project_id === p.id);
    const hrs = tasks.filter((t) => t.status !== "done").reduce((a, t) => a + (+t.hours_per_week || 0), 0);
    return `<div class="card"><div class="meta">${esc(p.kind)} · owner ${esc(nameOf(p.owner_id))}${hrs ? ` · ${hrs} h/wk open` : ""}</div>
      <h3>${esc(p.name)} <span class="pill ${p.status}">${p.status}</span></h3>
      ${p.description ? `<div>${esc(p.description)}</div>` : ""}
      <div>${tasks.map((t) => taskRow(t)).join("")}</div>
      ${me.is_admin ? taskForm(p.id) : ""}</div>`;
  }).join("") || `<p class="muted">No projects yet.</p>`;
  wireTaskSelects($("#proj-list"));
  $("#proj-list").querySelectorAll("form[data-proj]").forEach((f) => (f.onsubmit = addTask));
  $("#proj-list").querySelectorAll("select[name=skill]").forEach((s) => (s.onchange = () => suggest(s.form)));
}
function taskForm(pid) {
  const skills = S.skill_vocabulary.map((v) => `<option>${esc(v.skill)}</option>`).join("");
  return `<form data-proj="${pid}" style="display:grid;grid-template-columns:2fr 1fr .6fr .6fr 1.2fr auto;gap:6px;margin-top:8px">
    <input name="description" placeholder="New task" required /><select name="skill"><option value="">skill</option>${skills}</select>
    <input name="hours" type="number" min="0" step="0.5" placeholder="h/wk" /><input name="weeks" type="number" min="0" placeholder="wks" />
    <select name="assignee"><option value="">unassigned</option>${S.people.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select>
    <button class="small">Add</button></form>`;
}
// committed hours = open tasks assigned to the person
const committed = (pid) => S.tasks.filter((t) => t.assignee_id === pid && t.status !== "done").reduce((a, t) => a + (+t.hours_per_week || 0), 0);
function suggest(form) {
  const skill = form.skill.value, sel = form.assignee;
  const ranked = S.people.map((p) => {
    const sk = S.skills.find((s) => s.person_id === p.id && s.skill === skill);
    const free = p.hours_per_week == null ? null : p.hours_per_week - committed(p.id);
    return { p, sk, free };
  }).sort((a, b) => (!!b.sk - !!a.sk) || ((b.sk?.level || 0) - (a.sk?.level || 0)) || ((b.free ?? -1) - (a.free ?? -1)));
  sel.innerHTML = `<option value="">unassigned</option>` + ranked.map(({ p, sk, free }) =>
    `<option value="${p.id}">${esc(p.name)}${sk ? " ✓" + (sk.level ? sk.level : "") : ""}${free != null ? ` · ${free} h free` : ""}</option>`).join("");
}
async function addTask(e) {
  e.preventDefault(); const f = e.target;
  const r = await db.insert("tasks", { project_id: f.dataset.proj, description: f.description.value, skill: f.skill.value || null,
    hours_per_week: f.hours.value ? +f.hours.value : null, weeks: f.weeks.value ? +f.weeks.value : null, assignee_id: f.assignee.value || null, status: "open" });
  S.tasks.push(r); renderProjects();
}
$("#proj-form").onsubmit = async (e) => {
  e.preventDefault();
  const r = await db.insert("projects", { name: $("#proj-name").value, kind: $("#proj-kind").value, status: $("#proj-status").value, description: $("#proj-desc").value, owner_id: me.id });
  S.projects.push(r); e.target.reset(); renderProjects();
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
      ${p.id !== me.id ? `<button class="small ghost" data-note="${p.id}">Write a note</button>` : ""}</div></div>`;
  }).join("");
  $("#people-list").querySelectorAll("[data-s]").forEach((b) => (b.onclick = () => { skillFilter = skillFilter === b.dataset.s ? null : b.dataset.s; bodyView = "skill"; renderPeople(); }));
  $("#people-list").querySelectorAll("[data-note]").forEach((b) => (b.onclick = () => openNote(b.dataset.note)));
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
    const r = await db.insert("messages", { sender_id: me.id, recipient_id: noteTo, body });
    S.messages.push(r); $("#note-dialog").close();
  } catch (err) { $("#note-msg").textContent = "Couldn't send: " + err.message; $("#note-msg").className = "err"; }
};

// ---------- paperwork ----------
function renderPaperwork() {
  $("#doc-signers").innerHTML = S.people.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("");
  const docs = [...S.documents].sort((a, b) => (b.created_at > a.created_at ? 1 : -1));
  $("#doc-list").innerHTML = docs.map((d) => {
    const needsMe = d.status === "to_sign" && (d.signer_ids || []).includes(me.id);
    const signers = (d.signer_ids || []).map(nameOf).join(", ");
    return `<div class="doc"><div><div class="nm">${esc(d.title)} <span class="pill ${d.status}">${d.status.replace("_", " ")}</span>${needsMe ? ` <strong class="err">needs your signature</strong>` : ""}</div>
      <div class="muted">${esc(nameOf(d.uploaded_by))} · ${fmt(d.created_at)}${signers ? " · signers: " + esc(signers) : ""}</div></div>
      <button class="small ghost" data-path="${esc(d.storage_path)}">Download</button></div>`;
  }).join("") || `<p class="muted">No paperwork yet.</p>`;
  $("#doc-list").querySelectorAll("[data-path]").forEach((b) => (b.onclick = async () => {
    const u = await db.url(b.dataset.path); if (u) window.open(u, "_blank"); else alert("File not available.");
  }));
}
$("#doc-form").onsubmit = async (e) => {
  e.preventDefault();
  const file = $("#doc-file").files[0]; if (!file) return;
  const path = `${Date.now()}-${file.name.replace(/[^\w.\-]+/g, "_")}`;
  try {
    await db.upload(path, file);
    const r = await db.insert("documents", { title: $("#doc-title").value, storage_path: path, uploaded_by: me.id,
      status: $("#doc-status").value, signer_ids: [...$("#doc-signers").selectedOptions].map((o) => o.value) });
    S.documents.push(r); e.target.reset(); $("#doc-msg").textContent = "Uploaded."; renderPaperwork();
  } catch (err) { $("#doc-msg").textContent = "Upload failed: " + err.message; }
};

boot();
