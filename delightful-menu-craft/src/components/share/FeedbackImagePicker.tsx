import { useEffect, useMemo, useRef } from 'react';
import { ImagePlus, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { FEEDBACK_IMAGE_ACCEPT, MAX_FEEDBACK_IMAGES, checkFeedbackImage } from '@/lib/feedbackImages';

/** Picks up to 5 images for a feedback note; they upload when the note is sent. */
export function FeedbackImagePicker({
  files,
  onChange,
  disabled,
}: {
  files: File[];
  onChange: (files: File[]) => void;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const previews = useMemo(() => files.map((f) => URL.createObjectURL(f)), [files]);
  useEffect(() => () => previews.forEach((url) => URL.revokeObjectURL(url)), [previews]);

  const add = async (list: FileList | null) => {
    const picked = Array.from(list ?? []);
    if (inputRef.current) inputRef.current.value = '';
    const next = [...files];
    for (const file of picked) {
      if (next.length >= MAX_FEEDBACK_IMAGES) {
        toast.error(`Up to ${MAX_FEEDBACK_IMAGES} images per note.`);
        break;
      }
      const checked = await checkFeedbackImage(file);
      if ('error' in checked) toast.error(checked.error);
      else next.push(file);
    }
    onChange(next);
  };

  return (
    <div className="space-y-2">
      {files.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {files.map((file, i) => (
            <li
              key={previews[i]}
              className="relative h-16 w-16 overflow-hidden rounded-[var(--aio-r-2)] border border-border bg-muted"
            >
              <img src={previews[i]} alt={file.name} className="h-full w-full object-cover" />
              <button
                type="button"
                aria-label={`Remove ${file.name}`}
                disabled={disabled}
                onClick={() => onChange(files.filter((_, j) => j !== i))}
                className="absolute right-0.5 top-0.5 flex h-5 w-5 items-center justify-center rounded-full border border-border bg-background/90 text-foreground hover:bg-muted disabled:opacity-50"
              >
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-3">
        {files.length < MAX_FEEDBACK_IMAGES && (
          <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => inputRef.current?.click()}>
            <ImagePlus className="mr-1.5 h-4 w-4" />
            Add images
          </Button>
        )}
        <span className="text-xs text-muted-foreground">Up to {MAX_FEEDBACK_IMAGES} JPEG, PNG or WebP images, 5 MB each</span>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept={FEEDBACK_IMAGE_ACCEPT}
        multiple
        hidden
        onChange={(e) => void add(e.target.files)}
      />
    </div>
  );
}
