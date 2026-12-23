create table if not exists stories (
  id serial primary key,
  slug text unique,
  topic text not null,
  headline text not null,
  summary text not null,
  summary_sources jsonb not null default '[]',
  notes text not null default '',            -- research notes with [n] source marks; never shown to readers
  flags jsonb not null default '[]',         -- problems the fact-check step raised, for the editor
  status text not null default 'draft' check (status in ('draft','live','archived')),
  position int not null default 0,
  edition_date date not null,
  reported_at timestamptz not null default now(),
  replaces_id int references stories(id) on delete set null,
  created_at timestamptz not null default now(),
  published_at timestamptz
);
create table if not exists sources (
  story_id int not null references stories(id) on delete cascade,
  n int not null,
  outlet text not null,
  title text not null default '',
  url text,
  primary key (story_id, n)
);
create table if not exists questions (
  id serial primary key,
  story_id int not null references stories(id) on delete cascade,
  parent_id int references questions(id) on delete cascade,
  text text not null,
  kind text not null default 'fact' check (kind in ('fact','judgment')),
  pinned boolean not null default false,     -- the "Worth asking" slot
  origin text not null default 'steel' check (origin in ('steel','reader')),
  asked_as text,                             -- a reader's own wording, seen only by the editor
  hidden boolean not null default false,
  position int not null default 0,
  taps int not null default 0,
  views int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists questions_story on questions(story_id);
create table if not exists answers (
  question_id int primary key references questions(id) on delete cascade,
  body text not null default '',
  sides jsonb,                               -- [{label,text},{label,text}] for judgment calls
  sources jsonb not null default '[]',
  unknown boolean not null default false,    -- no answer could be confirmed; tried again later
  created_at timestamptz not null default now()
);
create table if not exists taps (
  question_id int not null references questions(id) on delete cascade,
  visitor text not null,
  story_id int not null references stories(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (question_id, visitor)
);
create index if not exists taps_when on taps(created_at);
create table if not exists reports (
  id serial primary key,
  question_id int not null references questions(id) on delete cascade,
  note text not null default '',
  resolved boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists usage (
  day date primary key,
  reader_turns int not null default 0,
  searches int not null default 0,
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cost numeric not null default 0
);

-- Added with the daily edition. Everything here must be safe to run again.
alter table stories add column if not exists auto boolean not null default false; -- went live without an editor
create table if not exists settings (
  key text primary key,
  value jsonb not null
);
create table if not exists daily (          -- one row per day, so a day is never done twice
  day date primary key,
  status text not null default 'running' check (status in ('running','done','failed')),
  plan jsonb not null default '[]',         -- [{topic, id?, error?}], so an interrupted run can pick up where it stopped
  attempts int not null default 1,
  written int not null default 0,
  published int not null default 0,
  error text,
  updated_at timestamptz not null default now()
);
