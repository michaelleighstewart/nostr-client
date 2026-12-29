import './App.css';

import { BrowserRouter as Router, Routes, Route, Link, useLocation } from "react-router-dom";
import Home from "./components/Home";
import EditProfile from "./components/EditProfile";
import Profile from "./components/Profile";
import GenerateKey from "./components/GenerateKey";
import PeopleToFollow from "./components/PeopleToFollow";
import Followers from "./components/Followers";
import Following from "./components/Following";
import Notifications from "./components/Notifications";
import Messages from "./components/Messages";
import Conversation from "./components/Conversation";
import Note from "./components/Note";
import Search from "./components/Search";
import NavBar from "./components/NavBar";
import BYOAlgorithm from "./components/BYOAlgorithm";
import Firehose from './components/Firehose';
import Gallery from './components/Gallery';
import Topic from './components/Topic';
import SharedAlgorithmPage from './components/SharedAlgorithmPage';
import { Suspense, lazy, useState, useEffect, useLayoutEffect, useMemo, useCallback, PropsWithChildren } from "react";

import { QueuedPool, toPubkey } from './utils/relayPool';
import { getNostrPublicKeySafe, getUserPublicKey } from './utils/profileUtils';
import { loadMutes } from './utils/mutes';
import { setViewer, useViewer } from './utils/noteStats';
import { safeSetItem } from './utils/cachingUtils';
import { startInbox } from './utils/privateMessages';
import { ToastContainer } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import Loading from './components/Loading';
import ConnectExtension from './components/ConnectExtension';
import Muted from './components/Muted';
import { EmptyState, PageTitle } from './components/ui';
import PageErrors from './components/PageErrors';
import FeedPlaceholders from './components/FeedPlaceholders';
import { getFeed } from './utils/feed';
import { validatePrivateKey } from './utils/helperFunctions';
import { isAnalyticsRunning, startAnalytics } from './utils/analytics';
import { HelmetProvider } from 'react-helmet-async';
import DefaultHelmet from './components/DefaultHelmet';

// The drawing library is larger than the rest of the app, so it only loads with the page that needs it
const SocialGraph = lazy(() => import('./components/SocialGraph'));

/** New pages start at the top. The feed looks after its own position. */
function ScrollToTop() {
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    if (pathname !== '/') window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

function Analytics() {
  const { pathname } = useLocation();
  useEffect(() => startAnalytics(pathname), [pathname]);
  return null;
}

/** Once a script has loaded, only a fresh page is rid of it. */
function WithoutAnalytics({ children }: PropsWithChildren) {
  const [reloading] = useState(isAnalyticsRunning);
  useEffect(() => { if (reloading) window.location.reload(); }, [reloading]);
  return reloading ? <Loading vCentered={false} /> : <>{children}</>;
}

/** Most extensions are there within this many milliseconds */
const EXTENSION_WAIT = 500;
const LATE_EXTENSION_WAIT = 5000;
/** How long to hold the page back while an extension says who the user is */
const CONNECT_WAIT = 1500;

/** One that can't be used would count as signed in, without saying as whom. */
function readStoredKey(): string {
  const stored = localStorage.getItem('privateKey')?.trim() ?? '';
  return validatePrivateKey(stored) || toPubkey(stored) ? stored : '';
}

function PageWidth({ children }: PropsWithChildren) {
  const { pathname } = useLocation();
  const width = pathname === '/byo-algorithm' ? 'max-w-5xl' : pathname === '/social-graph' ? 'max-w-4xl' : 'max-w-2xl';
  return <div className={`mx-auto ${width}`}>{children}</div>;
}

function App() {
  const pool = useMemo(() => new QueuedPool(), []);
  const [storedKey, setKey] = useState(readStoredKey);
  // Null while it isn't known whether there's an extension
  const [hasExtension, setHasExtension] = useState<boolean | null>(() => (window as any).nostr ? true : null);
  // Extensions can be locked, or the user can say no, so having one isn't the same as being signed in
  const [extensionKey, setExtensionKey] = useState<string | null>(null);
  // Whether it's clear who is signed in, or has taken too long
  const [settled, setSettled] = useState(false);

  const key = storedKey || extensionKey || '';
  /** Whether pages should sign with the extension */
  const nostrExists = hasExtension === null ? null : !!extensionKey;

  const handleSetKey = useCallback((value: string) => {
    if (validatePrivateKey(value)) {
      safeSetItem('privateKey', value);
    }
    setKey(value);
  }, []);

  // Gets the feed on its way while waiting to hear about an extension, as most people don't have one
  useEffect(() => {
    const hasPrivateKey = validatePrivateKey(key);
    if (nostrExists !== null || window.location.pathname !== '/' || (key && !hasPrivateKey)) return;
    getFeed({ pool, isLoggedIn: hasPrivateKey, nostrExists: false, keyValue: key }).start();
  }, []);

  // Extensions inject window.nostr shortly after load, and slow ones a while after
  useEffect(() => {
    if (hasExtension !== null) return;
    let timer: ReturnType<typeof setTimeout>;
    let waited = 0;
    const check = () => {
      if ((window as any).nostr) {
        setHasExtension(true);
        return;
      }
      if (waited === EXTENSION_WAIT) {
        setHasExtension(false);
        setSettled(true);
      }
      if (waited >= LATE_EXTENSION_WAIT) return;
      waited += 50;
      timer = setTimeout(check, 50);
    };
    check();
    return () => clearTimeout(timer);
  }, []);

  const connectExtension = useCallback(async (): Promise<boolean> => {
    const answer = await getNostrPublicKeySafe();
    const pubkey = answer && toPubkey(answer);
    if (pubkey) setExtensionKey(pubkey);
    setSettled(true);
    return !!pubkey;
  }, []);

  useEffect(() => {
    if (!hasExtension) return;
    connectExtension();
    // It may be waiting for the user, who can look around meanwhile
    const timer = setTimeout(() => setSettled(true), CONNECT_WAIT);
    return () => clearTimeout(timer);
  }, [hasExtension, connectExtension]);

  useEffect(() => {
    if (hasExtension === null) return;
    if (extensionKey || !storedKey) {
      setViewer(pool, extensionKey);
      return;
    }
    let cancelled = false;
    const pubkey = toPubkey(storedKey);
    (pubkey ? Promise.resolve(pubkey) : getUserPublicKey(false, storedKey).catch(() => null))
      .then(pk => { if (!cancelled) setViewer(pool, pk); });
    return () => { cancelled = true; };
  }, [pool, hasExtension, extensionKey, storedKey]);

  const viewer = useViewer();
  useEffect(() => { loadMutes(pool, viewer); }, [pool, viewer]);
  useEffect(() => {
    if (nostrExists === null) return;
    startInbox(pool, viewer ? { pool, pubkey: viewer, nostrExists, keyValue: key } : null);
    return () => startInbox(pool, null);
  }, [pool, viewer, nostrExists, key]);

  const isLoggedIn = !!key;
  // With a private key there's no need to wait and see if there's an extension too
  const isReady = settled || validatePrivateKey(key);

  const requireLogin = (page: JSX.Element) => isLoggedIn ? page : (
    <div className="page">
      {hasExtension ? (
        <EmptyState title="Waiting for your browser extension">
          <p className="mb-4">It hasn't signed you in yet. It may be locked, or asking for your approval.</p>
          <ConnectExtension connect={connectExtension} />
          <Link to="/generate-key" className="block mt-4 text-sm">Sign in another way</Link>
        </EmptyState>
      ) : (
        <EmptyState title="Sign in to see this page">
          <Link to="/generate-key" className="btn-primary inline-block mt-3 text-sm hover:text-white">Join or sign in</Link>
        </EmptyState>
      )}
    </div>
  );

  // Called rather than rendered as a component: one defined in here would be a new
  // component each time, so every page would lose its state whenever App updates
  function renderContent() {
    return (
      <div className="min-h-screen md:flex max-w-6xl mx-auto">
        <NavBar keyValue={key} setKey={handleSetKey} pool={pool} isLoggedIn={isReady ? isLoggedIn : null} />
        {/* Start pages afresh when the user signs in or out */}
        <main key={`${isLoggedIn} ${!!extensionKey}`} className="flex-1 min-w-0 px-4">
          <PageWidth>
            {!isReady ? <FeedPlaceholders /> : <PageErrors><Suspense fallback={<Loading vCentered={false} />}>
            <Routes>
              <Route index element={<Home keyValue={key} pool={pool} nostrExists={nostrExists} />} />
              <Route path="firehose" element={<Firehose pool={pool} />} />
              <Route path="topic/:topic" element={<Topic pool={pool} nostrExists={nostrExists} keyValue={key} />} />
              <Route path="edit-profile" element={requireLogin(<><PageTitle title="Edit profile" /><EditProfile keyValue={key} pool={pool} nostrExists={nostrExists} /></>)} />
              <Route path="profile/:npub" element={<Profile keyValue={key} pool={pool} nostrExists={nostrExists} />} />
              <Route path="profile" element={requireLogin(<Profile keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="notifications" element={requireLogin(<Notifications keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="social-graph" element={requireLogin(<><PageTitle title="Graph" /><SocialGraph keyValue={key} pool={pool} nostrExists={nostrExists} /></>)} />
              <Route path="messages" element={requireLogin(<Messages keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="generate-key" element={<WithoutAnalytics><GenerateKey isLoggedIn={isLoggedIn} connectExtension={hasExtension ? connectExtension : undefined} setKeyValue={handleSetKey} keyValue={key} pool={pool} nostrExists={nostrExists} /></WithoutAnalytics>} />
              <Route path="people-to-follow" element={requireLogin(<PeopleToFollow keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="profile/:npub/followers" element={<Followers keyValue={key} pool={pool} nostrExists={nostrExists} />} />
              <Route path="profile/:npub/following" element={<Following keyValue={key} pool={pool} nostrExists={nostrExists} />} />
              <Route path="conversation/:id" element={requireLogin(<Conversation pool={pool} nostrExists={nostrExists} keyValue={key} />)} />
              <Route path="note/:id" element={<Note pool={pool} nostrExists={nostrExists} keyValue={key} />} />
              <Route path="search" element={<Search pool={pool} nostrExists={nostrExists} keyValue={key} />} />
              <Route path="byo-algorithm" element={requireLogin(<BYOAlgorithm keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="algorithms" element={<Gallery keyValue={key} pool={pool} nostrExists={nostrExists} />} />
              <Route path="algorithm/:naddr" element={<SharedAlgorithmPage pool={pool} isLoggedIn={isLoggedIn} />} />
              <Route path="muted" element={requireLogin(<Muted keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="*" element={(
                <div className="page">
                  <PageTitle title="Page not found" />
                  <EmptyState title="Page not found">
                    <p className="mb-4">The link may be wrong, or the page may have moved.</p>
                    <Link to="/" className="btn-primary inline-block text-sm hover:text-white">Go to the feed</Link>
                  </EmptyState>
                </div>
              )} />
            </Routes>
            </Suspense></PageErrors>}
          </PageWidth>
        </main>
      </div>
      );
    }

  return (
    <HelmetProvider>
      <DefaultHelmet />
      <div className="min-h-screen">
        <Router>
          <ScrollToTop />
          <Analytics />
          {renderContent()}
        </Router>
        <ToastContainer 
          position="bottom-right"
          autoClose={3000}
          hideProgressBar
          newestOnTop={false}
          closeOnClick
          rtl={false}
          pauseOnFocusLoss
          draggable
          pauseOnHover
        />
      </div>
    </HelmetProvider>
  )
}

export default App;