import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Copy, Link2 } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { useWorkspaceSession, saveNow } from '@/lib/workspaceSync';
import { createShare, listShares, revokeShare, shareUrl, type WorkspaceShare } from '@/lib/shares';

const fmt = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

function statusOf(s: WorkspaceShare): { label: string; active: boolean } {
  if (s.revokedAt) return { label: 'Revoked', active: false };
  if (new Date(s.expiresAt).getTime() <= Date.now()) return { label: 'Expired', active: false };
  return { label: `Active, expires ${fmt(s.expiresAt)}`, active: true };
}

async function copy(token: string) {
  try {
    await navigator.clipboard.writeText(shareUrl(token));
    toast.success('Link copied to clipboard');
  } catch {
    toast.error('Could not copy the link');
  }
}

export function ShareLinkDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const currentId = useWorkspaceSession((s) => s.currentId);
  const isEditor = useWorkspaceSession((s) => s.isEditor);
  const [shares, setShares] = useState<WorkspaceShare[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [showOptional, setShowOptional] = useState(false);

  const refresh = useCallback(async () => {
    if (!currentId) return;
    setLoading(true);
    setError(null);
    try {
      setShares(await listShares(currentId));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load links');
    } finally {
      setLoading(false);
    }
  }, [currentId]);

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  const generate = async () => {
    if (!currentId) return;
    setGenerating(true);
    try {
      if (isEditor) {
        await saveNow();
        const status = useWorkspaceSession.getState().status;
        if (status === 'error' || status === 'conflict') {
          toast.error('Save your changes before sharing — the link was not created.');
          return;
        }
      }
      const share = await createShare(currentId, showOptional);
      await copy(share.token);
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to create link');
    } finally {
      setGenerating(false);
    }
  };

  const revoke = async (s: WorkspaceShare) => {
    if (!window.confirm('Revoke this link? Anyone with it will lose access.')) return;
    try {
      await revokeShare(s.id);
      toast.success('Link revoked');
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to revoke link');
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Share with client</DialogTitle>
          <DialogDescription>
            Creates a view-only snapshot of this project's menus for a client. Links expire after 10 days. Later edits won't show — generate a new link.
          </DialogDescription>
        </DialogHeader>

        {!currentId && <p className="text-[13px] text-ink-muted">Open a project to create a share link.</p>}

        <label className="flex items-center justify-between gap-3 text-[13px] text-ink">
          <span>
            Show optional modifiers on kiosk item page
            <span className="block text-[12px] text-ink-muted">How the link opens. The client can still switch it.</span>
          </span>
          <Switch checked={showOptional} onCheckedChange={setShowOptional} disabled={!currentId || generating} />
        </label>

        <button
          onClick={generate}
          disabled={!currentId || generating}
          className="inline-flex items-center justify-center gap-2 h-9 px-3 rounded-[var(--aio-r-2)] bg-primary text-primary-foreground text-[13px] font-medium disabled:opacity-50"
        >
          {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Link2 className="w-4 h-4" />}
          Generate link
        </button>

        {currentId && (
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {loading && <p className="text-[13px] text-ink-muted flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Loading links...</p>}
            {error && <p className="text-[13px] text-danger">{error}</p>}
            {!loading && !error && shares.length === 0 && <p className="text-[13px] text-ink-muted">No links yet.</p>}
            {shares.map((s) => {
              const st = statusOf(s);
              return (
                <div key={s.id} className="flex items-center justify-between gap-2 rounded-[var(--aio-r-2)] border border-rule px-3 py-2">
                  <div className="min-w-0">
                    <div className="text-[13px] text-ink">Created {fmt(s.createdAt)}</div>
                    <div className="text-[12px] text-ink-muted">{st.label}{s.showOptionalModifiers && ' · Optional modifiers shown'}</div>
                  </div>
                  {st.active && (
                    <div className="flex gap-1.5 shrink-0">
                      <button onClick={() => copy(s.token)} className="inline-flex items-center gap-1 h-8 px-2 rounded-[var(--aio-r-2)] border border-rule text-[12px] text-ink-2 hover:border-ink-2">
                        <Copy className="w-3.5 h-3.5" />Copy
                      </button>
                      <button onClick={() => revoke(s)} className="h-8 px-2 rounded-[var(--aio-r-2)] border border-rule text-[12px] text-danger hover:border-danger">
                        Revoke
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
