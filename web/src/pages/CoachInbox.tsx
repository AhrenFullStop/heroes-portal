import { useCallback, useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { LifeBuoy, ClipboardList, UserCheck, RefreshCw, Send, X } from 'lucide-react';
import { api } from '../api';
import type { CoachCase } from '../../../shared/types';

// Coach case desk: open escalations to claim + my claimed cases with the DM
// thread, report filing, and close. Conversations ride direct_messages
// (member <-> assigned coach), so "Open chat" jumps into the DM thread.
// Admins see the same desk plus reallocation controls.

type CaseView = CoachCase & { member_name?: string; username?: string };

const SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;

function severityColor(s?: string | null): string {
  switch (s) {
    case 'critical': return 'bg-red-500/15 text-red-400 border-red-500/40';
    case 'high': return 'bg-orange-500/15 text-orange-400 border-orange-500/40';
    case 'medium': return 'bg-amber-500/15 text-amber-400 border-amber-500/40';
    case 'low': return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/40';
    default: return 'bg-slate-700/30 text-slate-400 border-slate-600/40';
  }
}

export function CoachDesk({ isAdmin, onOpenDm }: { isAdmin: boolean; onOpenDm?: (userId: number) => void }) {
  const [open, setOpen] = useState<CaseView[]>([]);
  const [mine, setMine] = useState<CaseView[]>([]);
  const [all, setAll] = useState<CaseView[]>([]);
  const [coaches, setCoaches] = useState<{ id: number; display_name: string }[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [err, setErr] = useState(false);
  const [active, setActive] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ open: CaseView[]; mine: CaseView[] }>('/coach/cases');
      setOpen(res.open ?? []);
      setMine(res.mine ?? []);
      if (isAdmin) {
        const [a, c] = await Promise.all([
          api.get<{ cases: CaseView[] }>('/coach/cases/all'),
          api.get<{ coaches: { id: number; display_name: string }[] }>('/coach/coaches'),
        ]);
        setAll(a.cases ?? []);
        setCoaches(c.coaches ?? []);
      }
      setErr(false);
    } catch {
      setErr(true);
    } finally {
      setLoaded(true);
    }
  }, [isAdmin]);

  useEffect(() => {
    load();
    const t = setInterval(load, 15000); // desk stays fresh; polls are cheap
    return () => clearInterval(t);
  }, [load]);

  async function claim(id: number) {
    try {
      await api.post(`/coach/cases/${id}/claim`, {});
      await load();
      setActive(id);
    } catch { /* already claimed -> next poll reflects it */ }
  }

  async function close(id: number) {
    try {
      await api.post(`/coach/cases/${id}/close`, {});
      await load();
    } catch { /* noop */ }
  }

  async function reallocate(id: number, coachId: number | null) {
    try {
      await api.patch(`/coach/cases/${id}/assign`, { coach_id: coachId });
      await load();
    } catch { /* noop */ }
  }

  if (!loaded) {
    return <div className="rounded-2xl border border-slate-800/60 bg-slate-900/40 p-6 text-sm text-slate-500">Loading the desk…</div>;
  }
  if (err) {
    return <div className="rounded-2xl border border-slate-800/60 bg-slate-900/40 p-6 text-sm text-slate-500">Could not load cases. Try again.</div>;
  }

  const empty = open.length === 0 && mine.length === 0 && (!showAll || all.length === 0);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-[10px] font-bold uppercase tracking-[0.15em] text-slate-400">
          Open escalations ({open.length})
        </h3>
        <button onClick={load} className="p-2 rounded-lg text-slate-500 hover:text-amber-400" aria-label="Refresh">
          <RefreshCw size={14} />
        </button>
      </div>

      {empty && (
        <div className="rounded-2xl border border-slate-800/60 bg-slate-900/40 p-6 text-center">
          <LifeBuoy className="mx-auto mb-2 text-slate-600" size={22} />
          <p className="text-sm text-slate-500">Nothing on the desk. Escalations land here.</p>
        </div>
      )}

      {open.map((c) => <CaseRow key={`o${c.id}`} c={c} mode="open" onClaim={claim} />)}
      {mine.map((c) => (
        <CaseRow
          key={`m${c.id}`}
          c={c}
          mode={c.status === 'closed' ? 'closed' : 'mine'}
          active={active === c.id}
          onToggle={() => setActive(active === c.id ? null : c.id)}
          onClose={close}
          isAdmin={isAdmin}
          coaches={coaches}
          onReallocate={reallocate}
          onOpenDm={onOpenDm}
        />
      ))}

      {isAdmin && <CoachAnalytics />}

      {isAdmin && (
        <div className="pt-2">
          <button
            onClick={() => setShowAll(!showAll)}
            className="text-[10px] font-bold uppercase tracking-wider text-slate-500 hover:text-amber-400 flex items-center gap-1.5"
          >
            <ClipboardList size={12} />
            {showAll ? 'Hide full case log' : `Full case log (${all.length}) - admin`}
          </button>
          {showAll && all.map((c) => (
            <CaseRow
              key={`a${c.id}`}
              c={c}
              mode="log"
              isAdmin
              coaches={coaches}
              onReallocate={reallocate}
              onOpenDm={onOpenDm}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function CaseRow({
  c, mode, active, onToggle, onClaim, onClose, isAdmin, coaches, onReallocate, onOpenDm,
}: {
  c: CaseView;
  mode: 'open' | 'mine' | 'closed' | 'log';
  active?: boolean;
  onToggle?: () => void;
  onClaim?: (id: number) => void;
  onClose?: (id: number) => void;
  isAdmin?: boolean;
  coaches?: { id: number; display_name: string }[];
  onReallocate?: (id: number, coachId: number | null) => void;
  onOpenDm?: (userId: number) => void;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      className={`rounded-2xl border overflow-hidden ${mode === 'open' ? 'border-amber-500/40 bg-amber-500/5' : 'border-slate-800/60 bg-slate-900/40'}`}
    >
      <div className="flex items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-sm font-bold text-slate-100 truncate">
              {c.member_name ?? `Member #${c.user_id}`}
            </span>
            <span className={`shrink-0 text-[10px] font-black uppercase tracking-wider rounded-full px-2 py-0.5 border ${severityColor(c.severity)}`}>
              {c.severity ?? 'unrated'}
            </span>
          </div>
          <p className="text-xs text-slate-500 truncate mt-0.5">{c.notes ?? 'No notes yet.'}</p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {mode === 'open' && onClaim && (
            <button
              onClick={() => onClaim(c.id)}
              className="flex items-center gap-1.5 bg-amber-500 text-slate-950 font-black text-xs rounded-xl px-3 py-2 hover:bg-amber-400 active:scale-95 transition"
            >
              <UserCheck size={13} /> Claim
            </button>
          )}
          {(mode === 'mine' || mode === 'closed' || mode === 'log') && onToggle && (
            <button onClick={onToggle} className="text-xs font-bold text-slate-400 hover:text-amber-400 px-2 py-2">
              {active ? 'Hide' : 'Open'}
            </button>
          )}
        </div>
      </div>

      {active && (mode === 'mine' || mode === 'closed' || mode === 'log') && (
        <CaseDetail c={c} mode={mode} onClose={onClose} isAdmin={isAdmin} coaches={coaches} onReallocate={onReallocate} onOpenDm={onOpenDm} />
      )}
    </motion.div>
  );
}

function CaseDetail({
  c, mode, onClose, isAdmin, coaches, onReallocate, onOpenDm,
}: {
  c: CaseView;
  mode: 'mine' | 'closed' | 'log';
  onClose?: (id: number) => void;
  isAdmin?: boolean;
  coaches?: { id: number; display_name: string }[];
  onReallocate?: (id: number, coachId: number | null) => void;
  onOpenDm?: (userId: number) => void;
}) {
  const [severity, setSeverity] = useState<string>(c.severity ?? 'medium');
  const [mood, setMood] = useState(c.mood ?? '');
  const [notes, setNotes] = useState(c.notes ?? '');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function save() {
    if (saving) return;
    setSaving(true);
    setMsg(null);
    try {
      await api.post(`/coach/cases/${c.id}/report`, { severity, mood, notes });
      setMsg('Report saved - admins can see it now.');
    } catch {
      setMsg('Could not save the report.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="border-t border-slate-800/60 px-4 py-3 space-y-3">
      <div className="grid grid-cols-2 gap-3 text-xs text-slate-500">
        <div>Member: <span className="text-slate-300">@{c.username ?? c.user_id}</span></div>
        <div>Coach: <span className="text-slate-300">{c.coach_name ?? 'unassigned'}</span></div>
        <div>Opened: <span className="text-slate-300">{new Date(c.created_at).toLocaleDateString('en-ZA')}</span></div>
        <div>Status: <span className="text-slate-300">{c.status}</span></div>
      </div>

      {/* Conversation happens in the DM thread with the member */}
      <button
        type="button"
        onClick={() => onOpenDm?.(c.user_id)}
        className="flex items-center gap-1.5 text-xs font-bold text-amber-400 hover:text-amber-300"
      >
        <Send size={12} /> Open chat with {c.member_name ?? 'member'}
      </button>

      {mode === 'mine' && (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Severity</span>
            {SEVERITIES.map((s) => (
              <button
                key={s}
                onClick={() => setSeverity(s)}
                className={`text-[10px] font-black uppercase rounded-full px-2.5 py-1 border transition ${
                  severity === s ? severityColor(s) : 'border-slate-700 text-slate-500'
                }`}
              >
                {s}
              </button>
            ))}
          </div>
          <input
            value={mood}
            onChange={(e) => setMood(e.target.value)}
            placeholder="Mood read (anxious, hopeful, low…)"
            className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-amber-500"
          />
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            placeholder="Case notes for the admin log…"
            className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-sm resize-none focus:outline-none focus:border-amber-500"
          />
          <div className="flex items-center gap-2">
            <button
              onClick={save}
              disabled={saving}
              className="bg-amber-500 text-slate-950 font-black text-xs rounded-xl px-4 py-2 hover:bg-amber-400 disabled:opacity-40"
            >
              Save report
            </button>
            {onClose && (
              <button
                onClick={() => onClose(c.id)}
                className="flex items-center gap-1.5 text-xs font-bold text-slate-400 hover:text-red-400 border border-slate-700 rounded-xl px-3 py-2"
              >
                <X size={12} /> Close case
              </button>
            )}
          </div>
          {msg && <p className="text-xs text-slate-500">{msg}</p>}
        </div>
      )}

      {isAdmin && coaches && onReallocate && mode !== 'mine' && (
        <div className="flex items-center gap-2">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Reallocate</span>
          <select
            value={c.coach_id ?? ''}
            onChange={(e) => onReallocate(c.id, e.target.value ? Number(e.target.value) : null)}
            className="bg-slate-800 border border-slate-700 rounded-lg px-2 py-1.5 text-xs"
          >
            <option value="">Unassigned</option>
            {coaches.map((co) => <option key={co.id} value={co.id}>{co.display_name}</option>)}
          </select>
        </div>
      )}
    </div>
  );
}


const ANALYTICS_ROWS = [
  { key: 'open_cases', label: 'open' },
  { key: 'claimed_cases', label: 'active' },
  { key: 'closed_cases', label: 'closed' },
  { key: 'dm_count', label: 'messages' },
] as const;

function CoachAnalytics() {
  const [rows, setRows] = useState<{
    coach_id: number; coach_name: string; username: string;
    open_cases: number; claimed_cases: number; closed_cases: number;
    avg_turnaround_hours: string | null; avg_first_response_hours: string | null;
    dm_count: number;
  }[] | null>(null);

  useEffect(() => {
    let alive = true;
    api.get<{ analytics: typeof rows }>('/coach/analytics')
      .then((r) => { if (alive) setRows(r.analytics ?? []); })
      .catch(() => { if (alive) setRows([]); });
    return () => { alive = false; };
  }, []);

  if (rows === null) return null;
  if (rows.length === 0) return null;

  function fmtHours(v: string | null): string {
    if (v == null) return '—';
    const h = Number(v);
    if (!Number.isFinite(h)) return '—';
    if (h < 1) return `${Math.round(h * 60)}m`;
    if (h < 48) return `${h.toFixed(1)}h`;
    return `${Math.round(h / 24)}d`;
  }

  return (
    <div className="rounded-2xl border border-slate-800/60 bg-slate-900/40 overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-800/60">
        <h3 className="text-[10px] font-bold uppercase tracking-[0.15em] text-slate-400">Coach engagement</h3>
      </div>
      <div className="overflow-x-auto no-scrollbar">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-[9px] uppercase tracking-wider text-slate-500 border-b border-slate-800/60">
              <th className="px-4 py-2 font-bold">Coach</th>
              <th className="px-2 py-2 font-bold">Open</th>
              <th className="px-2 py-2 font-bold">Active</th>
              <th className="px-2 py-2 font-bold">Closed</th>
              <th className="px-2 py-2 font-bold">Avg close</th>
              <th className="px-2 py-2 font-bold">Avg 1st reply</th>
              <th className="px-4 py-2 font-bold">Messages</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.coach_id} className="border-b border-slate-800/40 last:border-0">
                <td className="px-4 py-2.5 font-bold text-slate-200 truncate max-w-[120px]">{r.coach_name}</td>
                <td className="px-2 py-2.5 text-slate-400">{r.open_cases}</td>
                <td className="px-2 py-2.5 text-amber-400 font-bold">{r.claimed_cases}</td>
                <td className="px-2 py-2.5 text-slate-400">{r.closed_cases}</td>
                <td className="px-2 py-2.5 text-slate-300">{fmtHours(r.avg_turnaround_hours)}</td>
                <td className="px-2 py-2.5 text-slate-300">{fmtHours(r.avg_first_response_hours)}</td>
                <td className="px-4 py-2.5 text-slate-400">{r.dm_count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
