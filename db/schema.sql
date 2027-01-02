-- Genesis members portal schema (Postgres / Neon). Run once in the Neon SQL editor, then seed.sql.
-- Access control lives in api/_lib.js: only people with an email here can sign in;
-- writes are gated by capabilities (admins can do everything).

-- Access tiers. What each tier may do lives in `capabilities`, so tiers can change without code changes.
create table access_levels (level text primary key, rank int not null, description text);
create table capabilities (level text references access_levels(level) on delete cascade, action text not null, primary key (level, action));

create table people (
  id text primary key,
  name text not null,
  email text unique,
  access_level text not null default 'volunteer' references access_levels(level),
  profile_completed_at timestamptz,
  hours_per_week numeric,
  availability_notes text,
  notes text
);
create table bodies (id text primary key, name text not null, basis text);
create table memberships (
  person_id text references people(id) on delete cascade,
  body_id text references bodies(id) on delete cascade,
  role text, status text not null default 'active' check (status in ('active','pending')),
  source text,
  primary key (person_id, body_id)
);
create table skill_vocabulary (skill text primary key, description text);
create table skills (
  person_id text references people(id) on delete cascade,
  skill text references skill_vocabulary(skill),
  level int check (level between 1 and 3),
  source text,
  primary key (person_id, skill)
);
create table projects (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null default 'research',
  status text not null default 'idea',
  owner_id text references people(id),
  description text,
  start_date date, end_date date,
  created_at timestamptz default now()
);
create table tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references projects(id) on delete cascade,
  description text not null,
  skill text references skill_vocabulary(skill),
  hours_per_week numeric, weeks int,
  assignee_id text references people(id),
  status text not null default 'open',
  due date,
  position int not null default 0,
  depends_on uuid[] not null default '{}',  -- task ids that must be done first
  details text,                             -- what the task involves, links, notes
  assignment text,                          -- pending (assignee hasn't answered) | accepted
  declined_by text references people(id) on delete set null
);
create table announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null, body text,
  author_id text references people(id),
  pinned boolean default false,
  created_at timestamptz default now()
);
create table messages (
  id uuid primary key default gen_random_uuid(),
  sender_id text references people(id) not null,
  recipient_id text references people(id) not null,
  body text not null,
  created_at timestamptz default now(),
  read_at timestamptz
);
create table documents (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  storage_path text not null,
  uploaded_by text references people(id),
  signer_ids text[] default '{}',
  status text not null default 'reference',
  note text,
  created_at timestamptz default now()
);

-- sign-in: one-time email links and sessions
create table login_tokens (
  token_hash text primary key,
  person_id text references people(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz
);
create table sessions (
  id text primary key,
  person_id text references people(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz default now()
);

-- feedback on the portal itself (admins read it)
create table feedback (
  id uuid primary key default gen_random_uuid(),
  person_id text references people(id) on delete set null,
  page text,
  body text not null,
  status text not null default 'new',
  created_at timestamptz default now()
);

-- workflow templates: reusable step lists; a new research or operations project can start from one
create table workflow_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text,
  created_at timestamptz default now(),
  -- recurring (e.g. annual filings): a project is created automatically lead_days before each deadline
  repeat_years int,            -- null = not recurring; 1 = every year; 2 = every other year
  anchor_year int,             -- a year the deadline falls in (for every-other-year schedules)
  due_month int, due_day int,  -- the deadline
  lead_days int default 60,    -- start this many days before the deadline
  default_assignee_id text references people(id) on delete set null,
  default_kind text default 'operations'
);
alter table projects add column template_id uuid references workflow_templates(id) on delete set null;
alter table projects add column cycle text;
create unique index projects_template_cycle on projects (template_id, cycle) where template_id is not null and cycle is not null;
create table workflow_steps (
  id uuid primary key default gen_random_uuid(),
  template_id uuid references workflow_templates(id) on delete cascade,
  position int not null default 0,
  description text not null,
  skill text references skill_vocabulary(skill),
  hours_per_week numeric,
  due_offset_days int,  -- days after the project's start
  after_positions int[], -- steps that must finish first; empty = none
  details text
);

-- project suggestions: anyone proposes a research or operations project and comments on others';
-- the board considers open ones at its next meeting and adopts them into the agenda or not
create table suggestions (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'research',
  title text not null,
  body text,
  author_id text references people(id) on delete set null,
  status text not null default 'open',   -- open | adopted | not_adopted
  decision_note text,                    -- the board's reason, meeting date
  project_id uuid references projects(id) on delete set null,
  created_at timestamptz default now()
);
create table suggestion_comments (
  id uuid primary key default gen_random_uuid(),
  suggestion_id uuid references suggestions(id) on delete cascade,
  author_id text references people(id) on delete set null,
  body text not null,
  created_at timestamptz default now()
);
