import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, RefreshCw } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useWorkspaceSession } from '@/lib/workspaceSync';
import { listFeedback, listShares, setFeedbackResolved, type ShareFeedback, type WorkspaceShare } from '@/lib/shares';
import { useMenuStore } from '@/store/menuStore';
import type { FeedbackSource, FeedbackTargetKind } from '@/lib/backend';
import { KIND_LABEL, describeTarget, targetSummary, type MenuLookup } from '@/lib/feedbackTargets';
import { Checkbox } from '@/components/ui/checkbox';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const fmtTime = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function shareStatus(s: WorkspaceShare): string {
  if (s.revokedAt) return 'Revoked';
  if (new Date(s.expiresAt).getTime() <= Date.now()) return 'Expired';
  return `Active, expires ${fmtDate(s.expiresAt)}`;
}

const NOTE_GROUPS: { title: string; kinds: FeedbackTargetKind[] }[] = [
  { title: 'Item notes', kinds: ['item'] },
  { title: 'Category notes', kinds: ['category'] },
  { title: 'Modifier notes', kinds: ['modifier', 'option'] },
  { title: 'General notes', kinds: ['general'] },
];

const SOURCE_LABEL: Record<FeedbackSource, string> = { pos: 'POS', kiosk: 'KIOSK', both: 'Both' };

const isHttpUrl = (u: string) => /^https?:\/\//i.test(u);

/** What the note is about; hovering shows where it sits in the open project. */
function NoteTarget({ f, lookup }: { f: ShareFeedback; lookup: MenuLookup }) {
  if (f.targetKind === 'general') return null;
  // Recomputed from the open project; the text captured with the note covers
  // targets that have since been renamed, moved or deleted.
  const live = describeTarget(lookup, f.targetKind, f.targetIds);
  const context = live ?? f.context;
  const label = (
    <div className="flex min-w-0 items-baseline gap-2 text-[13px] font-medium text-ink">
      <span className="shrink-0 rounded-[var(--aio-r-chip)] bg-surface-3 px-2 text-[12px] text-ink-muted">
        {KIND_LABEL[f.targetKind]}
      </span>
      <span className="min-w-0 break-words">
        {targetSummary(f.targetKind, f.targetLabels)}
        {f.menuName && <span className="font-normal text-ink-muted"> · {f.menuName}</span>}
      </span>
    </div>
  );
  if (!context) return label;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div tabIndex={0} className="w-fit max-w-full cursor-help rounded-[var(--aio-r-1)]">
          {label}
        </div>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" className="max-w-sm whitespace-pre-line">
        {context}
        {!live && <div className="mt-1 text-ink-muted">As it was when the note was left</div>}
      </TooltipContent>
    </Tooltip>
  );
}

function NoteRow({
  f,
  lookup,
  onToggle,
}: {
  f: ShareFeedback;
  lookup: MenuLookup;
  onToggle: (f: ShareFeedback, checked: boolean) => void;
}) {
  const resolved = f.resolvedAt != null;
  const images = f.imageUrls.filter(isHttpUrl);
  return (
    <div className="flex items-start gap-3 rounded-[var(--aio-r-2)] border border-rule bg-surface px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <NoteTarget f={f} lookup={lookup} />
        <p className={`text-[13px] text-ink-2 whitespace-pre-wrap break-words ${resolved ? 'line-through opacity-60' : ''}`}>{f.note}</p>
        {images.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {images.map((url, i) => (
              <a
                key={url}
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Open image ${i + 1} in a new tab`}
                className="block h-16 w-16 overflow-hidden rounded-[var(--aio-r-2)] border border-rule bg-surface-3 hover:border-ink-2"
              >
                <img src={url} alt="" loading="lazy" className="h-full w-full object-cover" />
              </a>
            ))}
          </div>
        )}
        <div className="text-[12px] text-ink-muted mt-0.5">
          {f.source && (
            <span className="mr-2 rounded-[var(--aio-r-chip)] bg-surface-3 px-2 font-medium text-ink-2">
              {SOURCE_LABEL[f.source]}
            </span>
          )}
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
  const lookup: MenuLookup = useMenuStore(
    useShallow((s) => ({
      menus: s.menus,
      categories: s.categories,
      items: s.items,
      categoryItems: s.categoryItems,
      itemModifiers: s.itemModifiers,
      categoryModifiers: s.categoryModifiers,
      modifiers: s.modifiers,
      modifierOptions: s.modifierOptions,
      modifierModifierOptions: s.modifierModifierOptions,
    })),
  );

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
        const notes = visible.filter((f) => f.shareId === share.id);
        const sections = NOTE_GROUPS.map(({ title, kinds }) => ({
          title,
          notes: notes.filter((f) => kinds.includes(f.targetKind)),
        })).filter((g) => g.notes.length > 0);
        return { share, sections };
      })
      .filter((g) => g.sections.length > 0);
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

        {groups.map(({ share, sections }) => (
          <section key={share.id} className="space-y-3">
            <h3 className="text-[13px] font-semibold text-ink">
              Link created {fmtDate(share.createdAt)} <span className="font-normal text-ink-muted">· {shareStatus(share)}</span>
            </h3>
            {sections.map(({ title, notes }) => (
              <div key={title} className="space-y-2">
                <h4 className="text-[12px] font-medium text-ink-muted">{title}</h4>
                {notes.map((f) => <NoteRow key={f.id} f={f} lookup={lookup} onToggle={toggle} />)}
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
