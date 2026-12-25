import { ChevronLeftIcon, ChevronRightIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

const MAX_SHOWN = 4;

interface Props {
  urls: string[];
  /** The note's tags, which can say how large each image is */
  tags: string[][];
}

/** NIP-92: "imeta" tags describe the files a note links to. */
function getAspectRatio(url: string, tags: string[][]): number | null {
  const about = tags.find(tag => tag[0] === 'imeta' && tag.includes(`url ${url}`));
  const [, width, height] = about?.find(part => part.startsWith('dim '))?.match(/^dim (\d+)x(\d+)$/) ?? [];
  return Number(width) > 0 && Number(height) > 0 ? Number(width) / Number(height) : null;
}

/** A note's images: one at its own shape, or several in a grid. Pressing one shows it full size. */
export default function NoteImages({ urls, tags }: Props) {
  const [open, setOpen] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const shown = urls.slice(0, MAX_SHOWN);

  if (urls.length === 1) {
    const ratio = getAspectRatio(urls[0], tags);
    return (
      <div className="mb-3" data-media>
        <button type="button" onClick={() => setOpen(0)} className="block max-w-full" aria-label="View image">
          {/* Holding the space stops the page jumping as images load */}
          <img
            src={urls[0]}
            alt=""
            loading="lazy"
            decoding="async"
            onLoad={() => setLoaded(true)}
            onError={() => setLoaded(true)}
            className={`rounded-xl border border-white/5 max-h-[32rem] max-w-full object-contain ${loaded ? '' : 'bg-white/5'}`}
            style={ratio
              ? { aspectRatio: ratio, width: `min(100%, ${32 * ratio}rem)` }
              : loaded ? undefined : { width: '100%', height: '18rem' }}
          />
        </button>
        {open !== null && <Lightbox urls={urls} index={open} onChange={setOpen} />}
      </div>
    );
  }

  return (
    <div className="mb-3" data-media>
      <div className="grid grid-cols-2 gap-1 rounded-xl overflow-hidden border border-white/5">
        {shown.map((url, index) => (
          <button
            key={url + index}
            type="button"
            onClick={() => setOpen(index)}
            aria-label={`View image ${index + 1} of ${urls.length}`}
            className={`relative bg-white/5 ${shown.length === 3 && index === 0 ? 'col-span-2 aspect-[2/1]' : shown.length === 2 ? 'aspect-[4/5]' : 'aspect-[4/3]'}`}
          >
            <img src={url} alt="" loading="lazy" decoding="async" className="absolute inset-0 w-full h-full object-cover" />
            {index === MAX_SHOWN - 1 && urls.length > MAX_SHOWN && (
              <span className="absolute inset-0 bg-black/60 flex items-center justify-center text-white text-2xl font-semibold">
                +{urls.length - MAX_SHOWN}
              </span>
            )}
          </button>
        ))}
      </div>
      {open !== null && <Lightbox urls={urls} index={open} onChange={setOpen} />}
    </div>
  );
}

function Lightbox({ urls, index, onChange }: { urls: string[]; index: number; onChange: (index: number | null) => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onChange(null);
      if (event.key === 'ArrowLeft' && index > 0) onChange(index - 1);
      if (event.key === 'ArrowRight' && index < urls.length - 1) onChange(index + 1);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [index, urls.length, onChange]);

  const button = 'absolute p-3 rounded-full bg-black/50 text-white hover:bg-black/80 transition-colors';
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Image"
      className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center"
      onClick={() => onChange(null)}
    >
      <img src={urls[index]} alt="" className="max-w-[95vw] max-h-[95vh] object-contain" onClick={event => event.stopPropagation()} />
      <button type="button" aria-label="Close" className={`${button} top-4 right-4`}><XMarkIcon className="h-5 w-5" /></button>
      {index > 0 && (
        <button type="button" aria-label="Previous image" className={`${button} left-4`} onClick={event => { event.stopPropagation(); onChange(index - 1); }}>
          <ChevronLeftIcon className="h-5 w-5" />
        </button>
      )}
      {index < urls.length - 1 && (
        <button type="button" aria-label="Next image" className={`${button} right-4`} onClick={event => { event.stopPropagation(); onChange(index + 1); }}>
          <ChevronRightIcon className="h-5 w-5" />
        </button>
      )}
    </div>,
    document.body
  );
}
