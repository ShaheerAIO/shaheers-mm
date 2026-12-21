import { useEffect, useMemo, useRef, useState } from 'react';
import aioMark from '@/assets/aio-mark.svg';
import { useParams } from 'react-router-dom';
import { ListChecks, Loader2, MessageSquare } from 'lucide-react';
import { toast } from 'sonner';
import { useMenuStore } from '@/store/menuStore';
import { getSharedSnapshot, addFeedback, uploadFeedbackImage, type SharedSnapshot } from '@/lib/shares';
import { itemsTarget, targetKey, targetTitle, type FeedbackTarget } from '@/lib/feedbackTargets';
import { POSPreview } from '@/components/menu-builder/POSPreview';
import { KioskPreview } from '@/components/menu-builder/kiosk-preview/KioskPreview';
import { ShareFeedbackProvider, type ShareFeedbackValue } from '@/contexts/ShareFeedbackContext';
import { FeedbackImagePicker } from '@/components/share/FeedbackImagePicker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import type { Item } from '@/types/menu';

type LoadState = 'loading' | 'invalid' | 'error' | 'ready';
interface SentNote { label: string; note: string; images: number }

const NAME_KEY = 'share-feedback-name';
/** The server's limit on targets per note. */
const MAX_BULK_ITEMS = 100;

export default function SharePreview() {
  const { token = '' } = useParams();
  const [state, setState] = useState<LoadState>('loading');
  const [shared, setShared] = useState<SharedSnapshot | null>(null);
  const [mode, setMode] = useState<'pos' | 'kiosk'>('pos');
  const [noted, setNoted] = useState<Set<string>>(new Set());
  const [sent, setSent] = useState<SentNote[]>([]);
  const [noteTarget, setNoteTarget] = useState<FeedbackTarget | null>(null);
  const [noteText, setNoteText] = useState('');
  const [noteFiles, setNoteFiles] = useState<File[]>([]);
  const [generalText, setGeneralText] = useState('');
  const [generalFiles, setGeneralFiles] = useState<File[]>([]);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [panelOpen, setPanelOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [clientName, setClientName] = useState(() => localStorage.getItem(NAME_KEY) ?? '');
  // Images already uploaded, so retrying a note that failed doesn't upload them again.
  const uploadedKeys = useRef(new WeakMap<File, string>());

  useEffect(() => {
    let cancelled = false;
    setState('loading');
    getSharedSnapshot(token)
      .then((res) => {
        if (cancelled) return;
        if (!res) {
          setState('invalid');
          return;
        }
        const store = useMenuStore.getState();
        store.hydrateWorkspace(res.snapshot, res.schemaVersion);
        store.setReadOnly(true);
        setShared(res);
        setState('ready');
      })
      .catch(() => {
        if (!cancelled) setState('error');
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const contextValue = useMemo<ShareFeedbackValue>(
    () => ({
      noted,
      openNote: (target) => {
        setNoteText('');
        setNoteFiles([]);
        setNoteTarget(target);
      },
      selecting,
      selectedItemIds: selectedIds,
      toggleItem: (item: Item) =>
        setSelectedIds((prev) => {
          const next = new Set(prev);
          if (!next.delete(item.id)) next.add(item.id);
          return next;
        }),
    }),
    [noted, selecting, selectedIds],
  );

  const setSelectMode = (on: boolean) => {
    setSelecting(on);
    setSelectedIds(new Set());
  };

  const requestBulkChange = () => {
    const menu = useMenuStore.getState();
    const picked = menu.items.filter((i) => selectedIds.has(i.id));
    if (picked.length > MAX_BULK_ITEMS) {
      toast.error(`Select up to ${MAX_BULK_ITEMS} items at a time.`);
      return;
    }
    if (picked.length) contextValue.openNote(itemsTarget(menu, picked));
  };

  const updateName = (v: string) => {
    setClientName(v);
    localStorage.setItem(NAME_KEY, v);
  };

  const currentMenuName = () => {
    const { menus, selectedMenuId } = useMenuStore.getState();
    return menus.find((m) => m.id === selectedMenuId)?.menuName;
  };

  /** Uploads the images, then sends one note. Throws with a readable message. */
  const send = async (target: FeedbackTarget, note: string, files: File[]) => {
    const imageKeys: string[] = [];
    for (const file of files) {
      let key = uploadedKeys.current.get(file);
      if (!key) {
        key = await uploadFeedbackImage(token, file);
        uploadedKeys.current.set(file, key);
      }
      imageKeys.push(key);
    }
    await addFeedback(token, {
      ...target,
      menuName: target.kind === 'general' ? undefined : currentMenuName(),
      clientName: clientName.trim() || undefined,
      note,
      imageKeys,
    });
    setSent((prev) => [...prev, { label: targetTitle(target.kind, target.labels), note, images: files.length }]);
  };

  const submitNote = async () => {
    if (!noteTarget || !noteText.trim()) return;
    setBusy(true);
    try {
      await send(noteTarget, noteText.trim(), noteFiles);
      toast.success('Note sent');
      setNoted((prev) => {
        const next = new Set(prev);
        for (const id of noteTarget.ids) next.add(targetKey(noteTarget.kind, id));
        return next;
      });
      if (noteTarget.kind === 'item' && noteTarget.ids.length > 1) setSelectMode(false);
      setNoteTarget(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not send note');
    } finally {
      setBusy(false);
    }
  };

  const submitGeneral = async () => {
    if (!generalText.trim()) return;
    setBusy(true);
    try {
      await send({ kind: 'general', ids: [], labels: [], context: null }, generalText.trim(), generalFiles);
      toast.success('Feedback sent');
      setGeneralText('');
      setGeneralFiles([]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not send feedback');
    } finally {
      setBusy(false);
    }
  };

  if (state !== 'ready' || !shared) {
    return (
      <div className="flex h-screen items-center justify-center bg-background p-6 text-center text-foreground">
        {state === 'loading' ? (
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        ) : (
          <p className="max-w-md text-sm text-muted-foreground">
            {state === 'invalid'
              ? 'This link has expired or is no longer available. Ask your menu contact for a new link.'
              : 'Something went wrong loading this preview. Please refresh, or ask your menu contact for a new link.'}
          </p>
        )}
      </div>
    );
  }

  const expires = new Date(shared.expiresAt).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <header className="grid grid-cols-1 items-center gap-4 border-b border-border px-4 py-3 sm:grid-cols-[1fr_auto_1fr]">
        <div className="flex min-w-0 items-center gap-3">
          <img src={aioMark} alt="AIO" className="h-6 w-auto" />
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold">{shared.workspaceName}</h1>
            <p className="truncate text-xs text-muted-foreground">
              Preview — view only · Link expires {expires}
            </p>
          </div>
        </div>
        <div className="flex justify-self-center rounded-xl border border-border bg-muted/40 p-1">
          {([['pos', 'POS (QSR / TSR)'], ['kiosk', 'Kiosk']] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={mode === key}
              onClick={() => setMode(key)}
              className={cn(
                'min-w-[10rem] rounded-lg px-6 py-2.5 text-base font-semibold transition-colors',
                mode === key
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 justify-self-end">
          <Button
            size="sm"
            variant={selecting ? 'default' : 'outline'}
            aria-pressed={selecting}
            onClick={() => setSelectMode(!selecting)}
          >
            <ListChecks className="mr-1.5 h-4 w-4" />
            {selecting ? 'Done selecting' : 'Select items'}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setPanelOpen(true)}>
            <MessageSquare className="mr-1.5 h-4 w-4" />
            Feedback{sent.length > 0 ? ` (${sent.length})` : ''}
          </Button>
        </div>
      </header>

      <ShareFeedbackProvider value={contextValue}>
        <div className="relative flex-1 overflow-hidden">
          <div className="absolute inset-0">{mode === 'pos' ? <POSPreview /> : <KioskPreview />}</div>
        </div>
      </ShareFeedbackProvider>

      {selecting && (
        <div
          role="region"
          aria-label="Selected items"
          className="flex flex-wrap items-center justify-center gap-3 border-t border-border bg-card px-4 py-3 text-sm"
        >
          {selectedIds.size === 0 ? (
            <span className="text-muted-foreground">Tick items to request one change for all of them.</span>
          ) : (
            <span className="font-medium">{selectedIds.size} selected</span>
          )}
          <Button size="sm" disabled={selectedIds.size === 0} onClick={requestBulkChange}>
            Request change
          </Button>
          <Button size="sm" variant="outline" disabled={selectedIds.size === 0} onClick={() => setSelectedIds(new Set())}>
            Clear
          </Button>
        </div>
      )}

      <Dialog open={!!noteTarget} onOpenChange={(o) => !o && !busy && setNoteTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="break-words">
              {noteTarget ? targetTitle(noteTarget.kind, noteTarget.labels) : ''}
            </DialogTitle>
            {noteTarget?.context ? (
              <DialogDescription className="whitespace-pre-line">{noteTarget.context}</DialogDescription>
            ) : (
              <DialogDescription className="sr-only">Leave a note for the menu team</DialogDescription>
            )}
          </DialogHeader>
          <Textarea
            autoFocus
            placeholder={
              noteTarget && noteTarget.ids.length > 1
                ? 'What should change for all of these? e.g. raise prices by $1'
                : 'What should change?'
            }
            maxLength={2000}
            rows={5}
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
          />
          <FeedbackImagePicker files={noteFiles} onChange={setNoteFiles} disabled={busy} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setNoteTarget(null)} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={submitNote} disabled={busy || !noteText.trim()}>
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              Submit
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Sheet open={panelOpen} onOpenChange={setPanelOpen}>
        <SheetContent className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-md">
          <SheetHeader>
            <SheetTitle>Feedback</SheetTitle>
          </SheetHeader>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Your name (optional)</label>
            <Input value={clientName} onChange={(e) => updateName(e.target.value)} maxLength={100} />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">General feedback</label>
            <Textarea
              rows={5}
              maxLength={2000}
              value={generalText}
              onChange={(e) => setGeneralText(e.target.value)}
            />
            <FeedbackImagePicker files={generalFiles} onChange={setGeneralFiles} disabled={busy} />
            <Button onClick={submitGeneral} disabled={busy || !generalText.trim()}>
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              Submit
            </Button>
          </div>
          <div className="space-y-2">
            <h3 className="text-sm font-medium">Notes you've sent</h3>
            {sent.length === 0 ? (
              <p className="text-xs text-muted-foreground">Nothing sent yet.</p>
            ) : (
              <ul className="space-y-2">
                {sent.map((n, i) => (
                  <li key={i} className="rounded-md border border-border p-2 text-sm">
                    <div className="break-words text-xs font-semibold text-muted-foreground">{n.label}</div>
                    <div className="whitespace-pre-wrap">{n.note}</div>
                    {n.images > 0 && (
                      <div className="mt-1 text-xs text-muted-foreground">
                        {n.images} {n.images === 1 ? 'image' : 'images'} attached
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
