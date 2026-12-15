import { Pool } from 'pg';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';

function resolveDatabaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const { POSTGRES_DB, POSTGRES_SERVER, POSTGRES_PASSWORD, POSTGRES_PORT, POSTGRES_USER } = process.env;
  if (!POSTGRES_DB || !POSTGRES_SERVER || !POSTGRES_USER) {
    throw new Error('No database config: set DATABASE_URL or the RunOS POSTGRES_* env vars');
  }
  const passwordPart = POSTGRES_PASSWORD ? `:${encodeURIComponent(POSTGRES_PASSWORD)}` : '';
  return `postgres://${POSTGRES_USER}${passwordPart}@${POSTGRES_SERVER}:${POSTGRES_PORT || 5432}/${POSTGRES_DB}`;
}

export const pool = new Pool({
  connectionString: resolveDatabaseUrl(),
  max: 10,
});

let schemaReady: Promise<void> | null = null;

export function initSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      // schema.sql lives at repo root db/ in dev; in the container we copy it next to dist.
      const candidates = [
        path.resolve(__dirname, '../../db/schema.sql'),
        path.resolve(__dirname, '../db/schema.sql'),
        path.resolve(process.cwd(), 'db/schema.sql'),
        path.resolve(process.cwd(), 'schema.sql'),
        path.resolve(__dirname, 'schema.sql'),
      ];
      let sql: string | null = null;
      for (const p of candidates) {
        if (fs.existsSync(p)) {
          sql = fs.readFileSync(p, 'utf8');
          break;
        }
      }
      if (!sql) throw new Error('schema.sql not found in any known location');
      await pool.query(sql);
      // Idempotent column additions for tables that already exist in live DBs
      // (CREATE TABLE IF NOT EXISTS does not extend them).
      await pool.query(`ALTER TABLE goals ADD COLUMN IF NOT EXISTS deadline date`);
      // AI-decided check-in cadence (phase B): poller claims goals whose
      // next_checkin_at is due; chat messages get a source tag.
      await pool.query(`ALTER TABLE goals ADD COLUMN IF NOT EXISTS checkin_days integer`);
      await pool.query(`ALTER TABLE goals ADD COLUMN IF NOT EXISTS next_checkin_at timestamptz`);
      await pool.query(`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'chat'`);
      // Coach tier (meeting decision): widen the users.role check to admit 'coach'.
      await pool.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check`);
      await pool.query(`ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','coach','alumnus'))`);
      await pool.query(`CREATE TABLE IF NOT EXISTS coach_cases (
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
      )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_coach_cases_status ON coach_cases(status)`);
      // Web push (VAPID): browser subscription endpoints, one per device.
      await pool.query(`CREATE TABLE IF NOT EXISTS push_subscriptions (
        id serial PRIMARY KEY,
        user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        endpoint text NOT NULL UNIQUE,
        p256dh text NOT NULL,
        auth text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
            // Move v2 (G foundation): custom movement types + per-log strength extras
      await pool.query(`CREATE TABLE IF NOT EXISTS move_types (
        id serial PRIMARY KEY,
        user_id integer REFERENCES users(id) ON DELETE CASCADE,
        name text NOT NULL,
        is_custom boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
      await pool.query(`ALTER TABLE workout_logs ADD COLUMN IF NOT EXISTS move_type_id integer REFERENCES move_types(id) ON DELETE SET NULL`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_workout_logs_move_type ON workout_logs(move_type_id)`);
      await pool.query(`CREATE TABLE IF NOT EXISTS move_logs_extras (
        move_log_id integer PRIMARY KEY REFERENCES workout_logs(id) ON DELETE CASCADE,
        weight_kg numeric,
        reps integer,
        notes text
      )`);

      // Opportunities review workflow (E): coaches submit, admins approve.
      await pool.query(`ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'approved' CHECK (review_status IN ('draft','pending','approved','rejected'))`);
      await pool.query(`ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS review_note text`);
      // Move G2: workout programs
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_workout_programs_owner ON workout_programs(owner_id)`);
      await pool.query(`CREATE TABLE IF NOT EXISTS workout_program_items (
  id serial PRIMARY KEY,
  program_id integer NOT NULL REFERENCES workout_programs(id) ON DELETE CASCADE,
  move_type_id integer REFERENCES move_types(id) ON DELETE SET NULL,
  workout_id integer REFERENCES workouts(id) ON DELETE SET NULL,
  day_index integer NOT NULL DEFAULT 0,
  sets integer,
  reps integer,
  position integer NOT NULL DEFAULT 0
)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_workout_program_items_program ON workout_program_items(program_id)`);
      // Backfill: legacy money summaries carrying the weak 'small slice' line get the
      // upgraded suggestion sentence. Idempotent - matches the exact legacy suffix.
      await pool.query(`
        UPDATE money_snapshots
        SET ai_summary = regexp_replace(
          ai_summary,
          'Even a small slice of that saved beats nothing\.',
          'Put away a fixed slice every month and watch compound growth work over 10 years.'
        )
        WHERE ai_summary LIKE '%Even a small slice of that saved beats nothing.%'
      `);
      // Move G3: exercise catalogue
      await pool.query(`CREATE TABLE IF NOT EXISTS exercises (
        id serial PRIMARY KEY,
        name text NOT NULL,
        emoji text NOT NULL DEFAULT '💪',
        how_to text NOT NULL DEFAULT '',
        equipment text NOT NULL DEFAULT 'none' CHECK (equipment IN ('none','basic','gym')),
        target text,
        created_by integer REFERENCES users(id) ON DELETE SET NULL,
        is_custom boolean NOT NULL DEFAULT false
      )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_exercises_equipment ON exercises(equipment)`);
      await pool.query(`CREATE TABLE IF NOT EXISTS exercise_logs (
        id serial PRIMARY KEY,
        user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        exercise_id integer REFERENCES exercises(id) ON DELETE SET NULL,
        workout_log_id integer REFERENCES workout_logs(id) ON DELETE CASCADE,
        sets integer,
        reps integer,
        weight_kg numeric,
        logged_on date NOT NULL DEFAULT CURRENT_DATE
      )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_exercise_logs_user ON exercise_logs(user_id, logged_on)`);
      await pool.query(`ALTER TABLE workout_program_items ADD COLUMN IF NOT EXISTS exercise_id integer REFERENCES exercises(id) ON DELETE SET NULL`);
// Legacy coach_messages is retired: escalations now create coach_cases rows and
      // coach conversations happen over direct_messages. Keep the old table for one
      // release so a rollback can still read history, then drop it in a later cut.
    })();
  }
  return schemaReady;
}

export async function ensureAdminFromEnv(): Promise<void> {
  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password) return;
  const q = await pool.query('SELECT COUNT(*)::int AS n FROM users');
  if (q.rows[0].n > 0) return;
  const hash = await bcrypt.hash(password, 10);
  await pool.query(
    `INSERT INTO users (username, password_hash, display_name, role)
     VALUES ($1, $2, $3, 'admin') ON CONFLICT (username) DO NOTHING`,
    [username, hash, 'HEROES Admin']
  );
  console.log(`[boot] admin account created: ${username}`);
}

export async function q<T = any>(text: string, params?: any[]): Promise<T[]> {
  const res = await pool.query(text, params);
  return res.rows as T[];
}
