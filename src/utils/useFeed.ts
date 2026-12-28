import { RefObject, useEffect, useLayoutEffect, useSyncExternalStore } from 'react';
import { Feed, Viewer, getFeed } from './feed';

const RESTORE_TIME = 1000;

const noteElements = (list: HTMLElement | null) => [...list?.querySelectorAll<HTMLElement>('[data-note]') ?? []];

/** The feed for the signed-in user, kept up to date while the page is open and put back where it was on return. */
export function useFeed(viewer: Viewer, listRef: RefObject<HTMLElement>): Feed {
  const feed = getFeed(viewer);
  useSyncExternalStore(feed.subscribe, feed.getState);

  useEffect(() => feed.open({
    atTop: () => window.scrollY < 150,
    readDownTo: () => {
      const onScreen = noteElements(listRef.current).filter(element => element.getBoundingClientRect().top < window.innerHeight);
      return onScreen.length > 0 ? Number(onScreen[onScreen.length - 1].dataset.postedAt) : null;
    }
  }), [feed, listRef]);
  useKeepPlace(feed, listRef);

  return feed;
}

/** Puts the page back where it was on return, going by the note at the top of the screen. */
export function useKeepPlace(feed: { anchor: Feed['anchor'] }, listRef: RefObject<HTMLElement>): void {
  useLayoutEffect(() => {
    // Otherwise the browser also tries to restore the position, and they fight
    window.history.scrollRestoration = 'manual';
    const { anchor } = feed;
    let frame = 0;
    const stop = () => cancelAnimationFrame(frame);
    if (anchor) {
      const until = Date.now() + RESTORE_TIME;
      // Notes change height as their contents load, so keep correcting for a moment
      const restore = () => {
        const element = noteElements(listRef.current).find(({ dataset }) => dataset.note === anchor.id);
        if (element) window.scrollBy(0, element.getBoundingClientRect().top - anchor.top);
        if (Date.now() < until) frame = requestAnimationFrame(restore);
      };
      restore();
    } else {
      window.scrollTo(0, 0);
    }
    const takeOver = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
    takeOver.forEach(type => window.addEventListener(type, stop, { passive: true }));

    let queued = 0;
    const onScroll = () => {
      queued ||= requestAnimationFrame(() => {
        queued = 0;
        const first = noteElements(listRef.current).find(element => element.getBoundingClientRect().bottom > 0);
        feed.anchor = first && window.scrollY > 0
          ? { id: first.dataset.note!, top: first.getBoundingClientRect().top }
          : null;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      stop();
      cancelAnimationFrame(queued);
      window.removeEventListener('scroll', onScroll);
      takeOver.forEach(type => window.removeEventListener(type, stop));
    };
  }, [feed, listRef]);
}
