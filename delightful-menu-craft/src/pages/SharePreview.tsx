import { useEffect, useMemo, useState } from 'react';
import aioMark from '@/assets/aio-mark.svg';
import { useParams } from 'react-router-dom';
import { Loader2, MessageSquare } from 'lucide-react';
import { toast } from 'sonner';
import { useMenuStore } from '@/store/menuStore';
import { getSharedSnapshot, addFeedback, type SharedSnapshot } from '@/lib/shares';
import { POSPreview } from '@/components/menu-builder/POSPreview';
import { KioskPreview } from '@/components/menu-builder/kiosk-preview/KioskPreview';
import { ShareFeedbackProvider } from '@/contexts/ShareFeedbackContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import type { Item } from '@/types/menu';

type LoadState = 'loading' | 'invalid' | 'error' | 'ready';
interface SentNote { label: string; note: string }

const NAME_KEY = 'share-feedback-name';

export default function SharePreview() {
  const { token = '' } = useParams();
  const [state, setState] = useState<LoadState>('loading');
  const [shared, setShared] = useState<SharedSnapshot | null>(null);
  const [mode, setMode] = useState<'pos' | 'kiosk'>('pos');
  const [notedIds, setNotedIds] = useState<Set<number>>(new Set());
  const [sent, setSent] = useState<SentNote[]>([]);
  const [noteItem, setNoteItem] = useState<Item | null>(null);
  const [noteText, setNoteText] = useState('');
  const [generalText, setGeneralText] = useState('');
  const [panelOpen, setPanelOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [clientName, setClientName] = useState(() => localStorage.getItem(NAME_KEY) ?? '');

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

  const contextValue = useMemo(
    () => ({
      notedItemIds: notedIds,
      openItemNote: (item: Item) => {
        setNoteText('');
        setNoteItem(item);
      },
    }),
    [notedIds],
  );

  const updateName = (v: string) => {
    setClientName(v);
    localStorage.setItem(NAME_KEY, v);
  };

  const currentMenuName = () => {
    const { menus, selectedMenuId } = useMenuStore.getState();
    return menus.find((m) => m.id === selectedMenuId)?.menuName;
  };

  const submitItemNote = async () => {
    if (!noteItem || !noteText.trim()) return;
    const itemName = noteItem.posDisplayName || noteItem.itemName;
    setBusy(true);
    try {
      await addFeedback(token, {
        itemId: noteItem.id,
        itemName,
        menuName: currentMenuName(),
        clientName: clientName.trim() || undefined,
        note: noteText.trim(),
      });
      toast.success('Note sent');
      setNotedIds((prev) => new Set(prev).add(noteItem.id));
      setSent((prev) => [...prev, { label: itemName, note: noteText.trim() }]);
      setNoteItem(null);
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
      await addFeedback(token, {
        itemId: null,
        clientName: clientName.trim() || undefined,
        note: generalText.trim(),
      });
      toast.success('Feedback sent');
      setSent((prev) => [...prev, { label: 'General', note: generalText.trim() }]);
      setGeneralText('');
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
        <Button size="sm" variant="outline" className="justify-self-end" onClick={() => setPanelOpen(true)}>
          <MessageSquare className="mr-1.5 h-4 w-4" />
          Feedback{sent.length > 0 ? ` (${sent.length})` : ''}
        </Button>
      </header>

      <ShareFeedbackProvider value={contextValue}>
        <div className="relative flex-1 overflow-hidden">
          <div className="absolute inset-0">{mode === 'pos' ? <POSPreview /> : <KioskPreview />}</div>
        </div>
      </ShareFeedbackProvider>

      <Dialog open={!!noteItem} onOpenChange={(o) => !o && setNoteItem(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{noteItem ? noteItem.posDisplayName || noteItem.itemName : ''}</DialogTitle>
          </DialogHeader>
          <Textarea
            autoFocus
            placeholder="What should change?"
            maxLength={2000}
            rows={5}
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setNoteItem(null)}>
              Cancel
            </Button>
            <Button onClick={submitItemNote} disabled={busy || !noteText.trim()}>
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
            <Button onClick={submitGeneral} disabled={busy || !generalText.trim()}>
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
                    <div className="text-xs font-semibold text-muted-foreground">{n.label}</div>
                    <div className="whitespace-pre-wrap">{n.note}</div>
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
