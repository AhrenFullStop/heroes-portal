// Shared types between server and web

export type Role = 'admin' | 'coach' | 'alumnus';

export interface User {
  id: number;
  username: string;
  display_name: string;
  role: Role;
  impersonating?: boolean;
}

export interface PersonaState {
  persona: string;
  is_custom: boolean;
  updated_at: string | null;
  default: string;
}

export interface SavingsGoal {
  id: number;
  name: string;
  target_amount: string;
  saved_amount: string;
  done: boolean;
  created_at: string;
}

export interface DirectMessage {
  id: number;
  from_user: number;
  to_user: number;
  content: string;
  read_at: string | null;
  created_at: string;
}

export interface DmConversation {
  user_id: number;
  display_name: string;
  username: string;
  last_message: string | null;
  last_at: string | null;
  unread: number;
}

// ---- Chat action protocol ----

export type ChatAction =
  | { type: 'log_checkin'; mood: string; note?: string }
  | { type: 'create_goal'; title: string; steps?: string[] }
  | { type: 'complete_step'; step_id: number }
  | { type: 'add_step'; goal_id: number; label: string }
  | { type: 'add_commitment'; text: string; due_date?: string }
  | { type: 'money_checkin'; income: number; expenses: Record<string, number> }
  | { type: 'log_workout'; workout_id?: number; note?: string }
  | { type: 'create_savings_goal'; name: string; target_amount: number }
  | { type: 'escalate_coach'; reason: string }
  | { type: 'celebrate_streak'; days: number }
  | { type: 'challenge_user'; challenge: string }
  | { type: 'community_pulse'; note: string };

export interface ChatTurn {
  reply: string;
  actions: ChatAction[];
}

// ---- API payload shapes ----

export interface ChatMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  source?: 'chat' | 'checkin';
  created_at: string;
  action_labels?: string[];
}

export interface GoalStep {
  id: number;
  goal_id: number;
  label: string;
  done: boolean;
  position: number;
}

export interface Goal {
  id: number;
  title: string;
  deadline?: string | null;
  checkin_days?: number | null;
  next_checkin_at?: string | null;
  status: 'active' | 'done' | 'archived';
  created_at: string;
  done_at: string | null;
  steps: GoalStep[];
}

export interface Commitment {
  id: number;
  text: string;
  due_date: string | null;
  status: 'open' | 'kept' | 'missed';
  created_at: string;
}

export interface Checkin {
  checkin_date: string;
  mood: string | null;
  note: string | null;
  source: string;
}

export interface StreakInfo {
  streak: number;
  today_done: boolean;
  history: Checkin[];
}

export interface MoneySnapshot {
  id: number;
  month_year: string;
  income: string;
  expenses: Record<string, number>;
  ai_summary: string | null;
  created_at: string;
}

export interface CirclePost {
  id: number;
  user_id: number;
  author_name: string;
  content: string;
  created_at: string;
  comments: CircleComment[];
}

export interface CircleComment {
  id: number;
  post_id: number;
  user_id: number;
  author_name: string;
  content: string;
  created_at: string;
}

export interface CoachMessage {
  id: number;
  direction: 'to_coach' | 'from_coach';
  content: string;
  created_at: string;
  resolved: boolean;
}

export interface CoachThread {
  user_id: number;
  display_name: string;
  username: string;
  unresolved: number;
  messages: CoachMessage[];
}

export interface CoachMyCase {
  status: 'open' | 'claimed' | 'closed';
  coach_name: string | null;
  severity: string | null;
  mood: string | null;
  notes: string | null;
}

export interface Workout {
  id: number;
  title: string;
  description: string;
  level: 'home' | 'gym';
  duration_min: number;
}

export interface WorkoutLog {
  id: number;
  workout_id: number | null;
  move_type_id: number | null;
  note: string | null;
  done_on: string;
  weight_kg: number | null;
  reps: number | null;
}

export interface MoveType {
  id: number;
  name: string;
  is_custom: boolean;
}

export interface ProgramItem {
  id: number;
  move_type_id: number | null;
  workout_id: number | null;
  exercise_id?: number | null;
  move_emoji_db?: string | null;
  day_index: number;
  sets: number | null;
  reps: number | null;
  position: number;
  /** Resolved display name (seeded workout title or custom type name); null when deleted. */
  move_name: string | null;
  /** Explainer emoji for the resolved move. */
  move_emoji: string | null;
}

export interface WorkoutProgram {
  id: number;
  owner_id: number;
  name: string;
  description: string;
  level: 'home' | 'gym';
  created_at: string;
  owner_name: string;
  item_count: number;
  day_count: number;
  is_owner: boolean;
}

export interface WorkoutProgramDetail extends WorkoutProgram {
  items: ProgramItem[];
}

export interface Opportunity {
  id: number;
  title: string;
  org: string;
  kind: 'job' | 'learnership' | 'bursary' | 'training';
  location: string | null;
  apply_url: string | null;
  description: string | null;
  closes_on: string | null;
  active: boolean;
  image_url: string | null;
  review_status?: 'draft' | 'pending' | 'approved' | 'rejected';
  review_note?: string | null;
  submitted_by?: string | null;
}

export interface AdminUser {
  id: number;
  username: string;
  display_name: string;
  role: Role;
  created_at: string;
}

// Voice
export interface VoiceTranscribeResponse {
  transcript: string;
}

// Admin overview
export interface MemberOverview {
  user_id: number;
  username: string;
  display_name: string;
  streak: number;
  last_checkin_date: string | null;
  mood_trend: { date: string; mood: string | null }[];
  risk_flag: 'none' | 'low_engagement' | 'mood_decline' | 'coach_open';
  active_goals: number;
  steps_done_7d: number;
  open_coach_cases: number;
  last_active_date: string | null;
}

export interface AdminOverviewResponse {
  members: MemberOverview[];
  generated_at: string;
}

export interface DirectoryMember {
  user_id: number;
  display_name: string;
  username: string;
}

export interface CoachCase {
  id: number;
  user_id: number;
  coach_id: number | null;
  status: 'open' | 'claimed' | 'closed';
  severity?: 'low' | 'medium' | 'high' | 'critical' | null;
  mood?: string | null;
  notes?: string | null;
  created_at: string;
  claimed_at?: string | null;
  closed_at?: string | null;
  member_name?: string;
  username?: string;
  coach_name?: string | null;
}

export interface CoachCaseReport {
  member_name?: string;
  coach_name?: string | null;
}

export interface Exercise {
  id: number;
  name: string;
  emoji: string;
  how_to: string;
  equipment: 'none' | 'basic' | 'gym';
  target: string | null;
  is_custom: boolean;
}
