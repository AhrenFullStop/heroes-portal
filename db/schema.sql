-- HEROES Alumni Portal schema. Single source of truth; executed at server boot.
-- Additive only: CREATE TABLE IF NOT EXISTS, ADD COLUMN IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS users (
  id serial PRIMARY KEY,
  username text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  display_name text NOT NULL,
  role text NOT NULL DEFAULT 'alumnus' CHECK (role IN ('admin','coach','alumnus')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user','assistant')),
  content text NOT NULL,
  archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Additive migrations (schema.sql re-runs at boot; these are safe no-ops when fresh)
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_chat_messages_user ON chat_messages(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS checkins (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  checkin_date date NOT NULL,
  mood text,
  note text,
  source text NOT NULL DEFAULT 'chat',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, checkin_date)
);

CREATE TABLE IF NOT EXISTS goals (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text NOT NULL,
  deadline date,
  checkin_days integer,
  next_checkin_at timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','done','archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz
);

CREATE TABLE IF NOT EXISTS goal_steps (
  id serial PRIMARY KEY,
  goal_id integer NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  label text NOT NULL,
  done boolean NOT NULL DEFAULT false,
  position integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_goal_steps_goal ON goal_steps(goal_id);

CREATE TABLE IF NOT EXISTS commitments (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text text NOT NULL,
  due_date date,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','kept','missed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS money_snapshots (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month_year text NOT NULL,
  income numeric NOT NULL DEFAULT 0,
  expenses jsonb NOT NULL DEFAULT '{}'::jsonb,
  ai_summary text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, month_year)
);

CREATE TABLE IF NOT EXISTS circle_posts (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS circle_comments (
  id serial PRIMARY KEY,
  post_id integer NOT NULL REFERENCES circle_posts(id) ON DELETE CASCADE,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS coach_cases (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  coach_id integer REFERENCES users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','claimed','closed')),
  severity text CHECK (severity IN ('low','medium','high','critical')),
  mood text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  closed_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_coach_cases_status ON coach_cases(status);

CREATE TABLE IF NOT EXISTS workouts (
  id serial PRIMARY KEY,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  level text NOT NULL CHECK (level IN ('home','gym')),
  duration_min integer NOT NULL DEFAULT 20,
  sort integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS workout_logs (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workout_id integer REFERENCES workouts(id) ON DELETE SET NULL,
  note text,
  done_on date NOT NULL DEFAULT CURRENT_DATE
);

CREATE TABLE IF NOT EXISTS opportunities (
  id serial PRIMARY KEY,
  title text NOT NULL,
  org text NOT NULL DEFAULT '',
  kind text NOT NULL CHECK (kind IN ('job','learnership','bursary','training')),
  location text,
  apply_url text,
  description text,
  closes_on date,
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS session (
  sid text PRIMARY KEY,
  sess jsonb NOT NULL,
  expire timestamp NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_expire ON session(expire);

-- Admin-editable Bra Hero personality (amended AFTER the core harness prompt)
CREATE TABLE IF NOT EXISTS app_settings (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Member-created savings goals (Money v2)
CREATE TABLE IF NOT EXISTS savings_goals (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  target_amount numeric NOT NULL CHECK (target_amount > 0),
  saved_amount numeric NOT NULL DEFAULT 0 CHECK (saved_amount >= 0),
  done boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Circle v2: votes, edits, soft-delete, images
ALTER TABLE circle_posts ADD COLUMN IF NOT EXISTS image_url text;
ALTER TABLE circle_posts ADD COLUMN IF NOT EXISTS edited_at timestamptz;
ALTER TABLE circle_posts ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
CREATE TABLE IF NOT EXISTS circle_votes (
  post_id integer NOT NULL REFERENCES circle_posts(id) ON DELETE CASCADE,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  value integer NOT NULL CHECK (value = 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);
-- Direct messages (small community: everyone may DM everyone; admin can too)
CREATE TABLE IF NOT EXISTS direct_messages (
  id serial PRIMARY KEY,
  from_user integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content text NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_dm_pair ON direct_messages(from_user, to_user, created_at);
-- Opportunities: admin images
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS image_url text;

-- Post images stored as bytes (container FS is ephemeral)
ALTER TABLE circle_posts ADD COLUMN IF NOT EXISTS image_data bytea;
ALTER TABLE circle_posts ADD COLUMN IF NOT EXISTS image_mime text;

-- Opportunity images (admin-uploaded, bytes in DB)
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS image_data bytea;
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS image_mime text;

-- Additive migrations (idempotent; safe no-ops on fresh DBs)
ALTER TABLE goals ADD COLUMN IF NOT EXISTS deadline date;
ALTER TABLE goals ADD COLUMN IF NOT EXISTS checkin_days integer;
ALTER TABLE goals ADD COLUMN IF NOT EXISTS next_checkin_at timestamptz;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'chat';

-- Web push (VAPID): one subscription row per browser endpoint.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Move v2 (G foundation): member-defined movement types + per-log extras
CREATE TABLE IF NOT EXISTS move_types (
  id serial PRIMARY KEY,
  user_id integer REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  is_custom boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Link column so a log can carry a custom movement type (workout_id stays for seeded ones)
ALTER TABLE workout_logs ADD COLUMN IF NOT EXISTS move_type_id integer REFERENCES move_types(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_workout_logs_move_type ON workout_logs(move_type_id);
-- Per-log strength extras (one row per log at most)
CREATE TABLE IF NOT EXISTS move_logs_extras (
  move_log_id integer PRIMARY KEY REFERENCES workout_logs(id) ON DELETE CASCADE,
  weight_kg numeric,
  reps integer,
  notes text
);


-- Opportunities review workflow (E): coaches submit for review; admins approve.
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'approved' CHECK (review_status IN ('draft','pending','approved','rejected'));
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS review_note text;

-- Move G2: member-built workout programs (community-visible in V1)
CREATE TABLE IF NOT EXISTS workout_programs (
  id serial PRIMARY KEY,
  owner_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  level text NOT NULL DEFAULT 'home' CHECK (level IN ('home','gym')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_workout_programs_owner ON workout_programs(owner_id);

CREATE TABLE IF NOT EXISTS workout_program_items (
  id serial PRIMARY KEY,
  program_id integer NOT NULL REFERENCES workout_programs(id) ON DELETE CASCADE,
  move_type_id integer REFERENCES move_types(id) ON DELETE SET NULL,
  workout_id integer REFERENCES workouts(id) ON DELETE SET NULL,
  day_index integer NOT NULL DEFAULT 0,
  sets integer,
  reps integer,
  position integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_workout_program_items_program ON workout_program_items(program_id);


-- Move G3: a catalogue of individual EXERCISES (distinct from seeded workout sessions)
CREATE TABLE IF NOT EXISTS exercises (
  id serial PRIMARY KEY,
  name text NOT NULL,
  emoji text NOT NULL DEFAULT '💪',
  how_to text NOT NULL DEFAULT '',
  equipment text NOT NULL DEFAULT 'none' CHECK (equipment IN ('none','basic','gym')),
  target text,
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  is_custom boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS idx_exercises_equipment ON exercises(equipment);

-- Per-exercise log line: a logged session/movement can carry exercise detail rows
CREATE TABLE IF NOT EXISTS exercise_logs (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exercise_id integer REFERENCES exercises(id) ON DELETE SET NULL,
  workout_log_id integer REFERENCES workout_logs(id) ON DELETE CASCADE,
  sets integer,
  reps integer,
  weight_kg numeric,
  logged_on date NOT NULL DEFAULT CURRENT_DATE
);
CREATE INDEX IF NOT EXISTS idx_exercise_logs_user ON exercise_logs(user_id, logged_on);

-- Programs reference exercises (additive link; move_type_id/workout_id stay for legacy items)
ALTER TABLE workout_program_items ADD COLUMN IF NOT EXISTS exercise_id integer REFERENCES exercises(id) ON DELETE SET NULL;

