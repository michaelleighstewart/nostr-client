import { ArrowUpOnSquareIcon } from '@heroicons/react/24/outline';
import { showCustomToast } from './CustomToast';

/** Phones have a good menu for this. On computers people mostly want the link. */
const hasShareMenu = () => !!navigator.share && window.matchMedia('(pointer: coarse)').matches;

/** Shares a page of this site, by its path. */
export default function ShareButton({ path, title }: { path: string; title: string }) {
  const share = async () => {
    const url = window.location.origin + path;
    if (hasShareMenu()) {
      try {
        await navigator.share({ title, url });
        return;
      } catch (error) {
        // They closed the menu
        if ((error as Error).name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      showCustomToast('Link copied', 'success');
    } catch {
      showCustomToast("Couldn't copy the link. You can copy it from the address bar instead.", 'error');
    }
  };
  return (
    <button type="button" onClick={share} title="Share" aria-label="Share" className="p-2 rounded-full text-gray-400 hover:text-violet-400 hover:bg-white/5 transition-colors">
      <ArrowUpOnSquareIcon className="h-[18px] w-[18px]" />
    </button>
  );
}
