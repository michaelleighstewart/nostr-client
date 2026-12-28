import {
  ArrowRightOnRectangleIcon, BellIcon, EllipsisHorizontalIcon, EnvelopeIcon, HomeIcon, KeyIcon, MagnifyingGlassIcon,
  ShareIcon, UserGroupIcon, UserIcon, AdjustmentsHorizontalIcon
} from '@heroicons/react/24/outline';
import { SimplePool } from 'nostr-tools';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useUnread } from '../utils/alerts';
import { showNewest } from '../utils/feed';
import { validatePrivateKey } from '../utils/helperFunctions';
import { Metadata } from '../utils/interfaces';
import { loadMetadata } from '../utils/metadataLoader';
import { useViewer } from '../utils/noteStats';
import { forgetWallet } from '../utils/wallet';
import { Avatar, Dialog } from './ui';

interface NavBarProps {
  keyValue: string;
  setKey: (val: string) => void;
  pool: SimplePool | null;
  /** Null until it's known whether there's a browser extension */
  isLoggedIn: boolean | null;
}

interface Item {
  path: string;
  icon: typeof HomeIcon;
  label: string;
  badge?: boolean;
}

export default function NavBar({ keyValue, setKey, pool, isLoggedIn }: NavBarProps) {
  const { pathname } = useLocation();
  const viewer = useViewer();
  const unread = useUnread(pool, viewer);
  const [profile, setProfile] = useState<Metadata>();
  const [moreOpen, setMoreOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // An extension decides who is signed in, so there is only something to sign out of with a key
  const canSignOut = validatePrivateKey(keyValue);

  useEffect(() => {
    setProfile(undefined);
    if (!pool || !viewer) return;
    let cancelled = false;
    loadMetadata(pool, [viewer]).then(loaded => { if (!cancelled) setProfile(loaded[viewer]); });
    return () => { cancelled = true; };
    // Looked up again after a change of page, as the user may have edited their profile
  }, [pool, viewer, pathname === '/profile']); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => setMoreOpen(false), [pathname]);

  const signOut = () => {
    localStorage.removeItem('privateKey');
    if (viewer) forgetWallet(viewer);
    setConfirming(false);
    setKey('');
  };

  const main: Item[] = [
    { path: '/', icon: HomeIcon, label: 'Home' },
    { path: '/search', icon: MagnifyingGlassIcon, label: 'Search' },
    ...(isLoggedIn ? [
      { path: '/notifications', icon: BellIcon, label: 'Alerts', badge: unread.alerts },
      { path: '/messages', icon: EnvelopeIcon, label: 'Messages', badge: unread.messages }
    ] : [])
  ];
  const more: Item[] = isLoggedIn ? [
    { path: '/profile', icon: UserIcon, label: 'Profile' },
    { path: '/people-to-follow', icon: UserGroupIcon, label: 'Discover' },
    { path: '/byo-algorithm', icon: AdjustmentsHorizontalIcon, label: 'Algorithms' },
    { path: '/social-graph', icon: ShareIcon, label: 'Graph' },
    { path: '/generate-key', icon: KeyIcon, label: 'Keys & wallet' }
  ] : [];

  const badge = <span className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 bg-violet-500 rounded-full ring-2 ring-[var(--color-bg-primary)]"><span className="sr-only">New</span></span>;
  const linkProps = (path: string) => ({
    to: path,
    onClick: path === '/' && pathname === '/' ? showNewest : undefined,
    'aria-current': pathname === path ? 'page' as const : undefined
  });

  const sideLink = ({ path, icon: Icon, label, badge: hasBadge }: Item) => (
    <Link
      key={path}
      {...linkProps(path)}
      title={label}
      className={`flex items-center justify-center lg:justify-start gap-4 p-3 rounded-lg text-[15px] transition-colors
        ${pathname === path ? 'text-white font-semibold bg-white/[0.07]' : 'text-gray-400 font-medium hover:text-white hover:bg-white/5'}`}
    >
      <span className="relative flex-shrink-0"><Icon className="h-6 w-6" strokeWidth={pathname === path ? 2.2 : 1.5} />{hasBadge && badge}</span>
      <span className="hidden lg:inline">{label}</span>
    </Link>
  );

  const bottomItem = (active: boolean) =>
    `flex flex-col items-center gap-0.5 py-1.5 px-2 rounded-lg text-xs font-medium transition-colors ${active ? 'text-violet-400' : 'text-gray-400'}`;

  return (
    <>
      {/* Side bar: icons on medium screens, labelled on large ones */}
      <nav aria-label="Main" className="hidden md:flex flex-col sticky top-0 h-screen w-[4.5rem] lg:w-60 flex-shrink-0 py-4 px-3 overflow-y-auto border-r border-white/5">
        <Link {...linkProps('/')} aria-label="Ghostcopywrite home" className="flex items-center justify-center lg:justify-start gap-2 px-2 mb-4 text-white hover:text-white">
          <img src="/ostrich.png" alt="" className="h-10 w-10 object-contain" />
          <span className="hidden lg:inline text-lg font-bold">Ghostcopywrite</span>
        </Link>
        <div className="space-y-1">{main.map(sideLink)}{more.map(sideLink)}</div>
        <div className="mt-auto pt-4">
          {isLoggedIn === false && (
            <Link to="/generate-key" title="Sign in" className="btn-primary flex items-center justify-center gap-2 text-sm hover:text-white">
              <KeyIcon className="h-5 w-5 lg:hidden" />
              <span className="hidden lg:inline">Join or sign in</span>
            </Link>
          )}
          {isLoggedIn && viewer && (
            <div className="flex flex-col lg:flex-row items-center gap-2">
              <Link to="/profile" title="Your profile" className="flex items-center gap-3 min-w-0 flex-1 p-1 text-white hover:text-white">
                <Avatar src={profile?.picture} name={profile?.name} />
                <span className="hidden lg:block text-sm font-semibold truncate">{profile?.name || 'You'}</span>
              </Link>
              {canSignOut && (
                <button type="button" onClick={() => setConfirming(true)} title="Sign out" aria-label="Sign out" className="btn-ghost p-2 hover:!text-red-400">
                  <ArrowRightOnRectangleIcon className="h-5 w-5" />
                </button>
              )}
            </div>
          )}
        </div>
      </nav>

      {/* Bottom bar on phones */}
      <nav aria-label="Main" className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-[#1a1a2e]/95 backdrop-blur-md border-t border-white/10" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
        <div className="flex items-center justify-around px-2 py-1">
          {main.map(({ path, icon: Icon, label, badge: hasBadge }) => (
            <Link key={path} {...linkProps(path)} className={bottomItem(pathname === path && !moreOpen)}>
              <span className="relative"><Icon className="h-6 w-6" />{hasBadge && badge}</span>
              <span>{label}</span>
            </Link>
          ))}
          {isLoggedIn ? (
            <button type="button" onClick={() => setMoreOpen(!moreOpen)} aria-expanded={moreOpen}
              className={bottomItem(moreOpen || more.some(({ path }) => path === pathname))}>
              <EllipsisHorizontalIcon className="h-6 w-6" />
              <span>More</span>
            </button>
          ) : isLoggedIn === false && (
            <Link to="/generate-key" className={bottomItem(pathname === '/generate-key')}>
              <KeyIcon className="h-6 w-6" />
              <span>Sign in</span>
            </Link>
          )}
        </div>
      </nav>

      {moreOpen && (
        <div className="md:hidden fixed inset-0 z-30 bg-black/50" onClick={() => setMoreOpen(false)}>
          <div className="absolute bottom-0 inset-x-0 p-4 pb-24 rounded-t-xl bg-[var(--color-bg-card)] border-t border-white/10" onClick={event => event.stopPropagation()}>
            <div className="grid grid-cols-3 gap-2">
              {more.map(({ path, icon: Icon, label }) => (
                <Link key={path} to={path} onClick={() => setMoreOpen(false)}
                  className={`flex flex-col items-center gap-1.5 py-4 rounded-lg text-sm ${pathname === path ? 'text-violet-400 bg-violet-500/10' : 'text-gray-300 bg-white/[0.04]'}`}>
                  <Icon className="h-6 w-6" />
                  {label}
                </Link>
              ))}
              {canSignOut && (
                <button type="button" onClick={() => { setMoreOpen(false); setConfirming(true); }}
                  className="flex flex-col items-center gap-1.5 py-4 rounded-lg text-sm font-medium text-red-400 bg-white/[0.04]">
                  <ArrowRightOnRectangleIcon className="h-6 w-6" />
                  Sign out
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {confirming && (
        <Dialog title="Have you saved your private key?" onClose={() => setConfirming(false)}>
          <p className="text-sm text-gray-300 leading-relaxed mb-5">
            Your private key is the only way back into this account, and signing out removes it from this browser. Nobody can recover it for you.
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn-danger text-sm" onClick={signOut}>Sign out</button>
            <Link to="/generate-key" className="btn-primary text-sm hover:text-white" onClick={() => setConfirming(false)}>Show my key</Link>
          </div>
        </Dialog>
      )}
    </>
  );
}
