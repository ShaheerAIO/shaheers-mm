import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, RefreshCw } from 'lucide-react';
import { useWorkspaceSession } from '@/lib/workspaceSync';
import { listFeedback, listShares, setFeedbackResolved, type ShareFeedback, type WorkspaceShare } from '@/lib/shares';
import { Checkbox } from '@/components/ui/checkbox';

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const fmtTime = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function shareStatus(s: WorkspaceShare): string {
  if (s.revokedAt) return 'Revoked';
  if (new Date(s.expiresAt).getTime() <= Date.now()) return 'Expired';
  return `Active, expires ${fmtDate(s.expiresAt)}`;
}

function NoteRow({ f, onToggle }: { f: ShareFeedback; onToggle: (f: ShareFeedback, checked: boolean) => void }) {
  const resolved = f.resolvedAt != null;
  return (
    <div className="flex items-start gap-3 rounded-[var(--aio-r-2)] border border-rule bg-surface px-3 py-2.5">
      <div className="min-w-0 flex-1">
        {f.itemId != null && (
          <div className="text-[13px] font-medium text-ink">
            {f.itemName ?? 'Item'}
            {f.menuName && <span className="font-normal text-ink-muted"> · {f.menuName}</span>}
          </div>
        )}
        <p className={`text-[13px] text-ink-2 whitespace-pre-wrap break-words ${resolved ? 'line-through opacity-60' : ''}`}>{f.note}</p>
        <div className="text-[12px] text-ink-muted mt-0.5">
          {f.clientName ?? 'Anonymous'} · {fmtTime(f.createdAt)}
        </div>
      </div>
      <label className="flex items-center gap-1.5 text-[12px] text-ink-muted shrink-0 cursor-pointer">
        <Checkbox checked={resolved} onCheckedChange={(c) => onToggle(f, c === true)} />
        Resolved
      </label>
    </div>
  );
}

export function FeedbackContent() {
  const currentId = useWorkspaceSession((s) => s.currentId);
  const [feedback, setFeedback] = useState<ShareFeedback[]>([]);
  const [shares, setShares] = useState<WorkspaceShare[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);

  const load = useCallback(async () => {
    if (!currentId) return;
    setLoading(true);
    setError(null);
    try {
      const [fb, sh] = await Promise.all([listFeedback(currentId), listShares(currentId)]);
      setFeedback(fb);
      setShares(sh);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load feedback');
    } finally {
      setLoading(false);
    }
  }, [currentId]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (f: ShareFeedback, checked: boolean) => {
    const prev = f.resolvedAt;
    const apply = (v: string | null) =>
      setFeedback((list) => list.map((x) => (x.id === f.id ? { ...x, resolvedAt: v } : x)));
    apply(checked ? new Date().toISOString() : null);
    try {
      await setFeedbackResolved(f.id, checked);
    } catch (e) {
      apply(prev);
      toast.error(e instanceof Error ? e.message : 'Failed to update feedback');
    }
  };

  const openCount = feedback.filter((f) => !f.resolvedAt).length;
  const resolvedCount = feedback.length - openCount;

  const groups = useMemo(() => {
    const visible = showResolved ? feedback : feedback.filter((f) => !f.resolvedAt);
    const sorted = [...shares].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return sorted
      .map((share) => {
        const items = visible.filter((f) => f.shareId === share.id);
        return { share, itemNotes: items.filter((f) => f.itemId != null), general: items.filter((f) => f.itemId == null) };
      })
      .filter((g) => g.itemNotes.length + g.general.length > 0);
  }, [feedback, shares, showResolved]);

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-3xl mx-auto p-6 space-y-6">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h2 className="text-lg font-semibold text-ink">Client feedback</h2>
            <p className="text-[13px] text-ink-muted">{openCount} open · {resolvedCount} resolved</p>
          </div>
          <div className="flex items-center gap-4">
            <label className="flex items-center gap-2 text-[13px] text-ink-2 cursor-pointer">
              <Checkbox checked={showResolved} onCheckedChange={(c) => setShowResolved(c === true)} />
              Show resolved
            </label>
            <button
              onClick={() => void load()}
              disabled={loading || !currentId}
              className="inline-flex items-center gap-2 h-9 px-3 rounded-[var(--aio-r-2)] border border-rule bg-surface text-[13px] font-medium text-ink-2 hover:border-ink-2 hover:text-ink disabled:opacity-50"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
              Refresh
            </button>
          </div>
        </div>

        {!currentId && <p className="text-[13px] text-ink-muted">Open a project to see client feedback.</p>}
        {error && <p className="text-[13px] text-danger">{error}</p>}
        {currentId && !loading && !error && groups.length === 0 && (
          <p className="text-[13px] text-ink-muted">
            {feedback.length === 0
              ? "No feedback yet. Use 'Share with client' in the menu builder to send a preview link."
              : 'No open feedback. Turn on "Show resolved" to see resolved notes.'}
          </p>
        )}

        {groups.map(({ share, itemNotes, general }) => (
          <section key={share.id} className="space-y-3">
            <h3 className="text-[13px] font-semibold text-ink">
              Link created {fmtDate(share.createdAt)} <span className="font-normal text-ink-muted">· {shareStatus(share)}</span>
            </h3>
            {itemNotes.length > 0 && (
              <div className="space-y-2">
                <div className="text-[12px] uppercase tracking-wide text-ink-muted">Item notes</div>
                {itemNotes.map((f) => <NoteRow key={f.id} f={f} onToggle={toggle} />)}
              </div>
            )}
            {general.length > 0 && (
              <div className="space-y-2">
                <div className="text-[12px] uppercase tracking-wide text-ink-muted">General notes</div>
                {general.map((f) => <NoteRow key={f.id} f={f} onToggle={toggle} />)}
              </div>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
