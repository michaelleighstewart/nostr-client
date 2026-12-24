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
import SharedAlgorithmPage from './components/SharedAlgorithmPage';
import { Suspense, lazy, useState, useEffect, useLayoutEffect, useMemo, useCallback, PropsWithChildren } from "react";

import { QueuedPool, toPubkey } from './utils/relayPool';
import { getNostrPublicKeySafe, getUserPublicKey } from './utils/profileUtils';
import { setViewer } from './utils/noteStats';
import { safeSetItem } from './utils/cachingUtils';
import { ToastContainer } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import Loading from './components/Loading';
import { EmptyState } from './components/ui';
import FeedPlaceholders from './components/FeedPlaceholders';
import { getFeed } from './utils/feed';
import { validatePrivateKey } from './utils/helperFunctions';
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

function PageWidth({ children }: PropsWithChildren) {
  const { pathname } = useLocation();
  return <div className={`mx-auto ${pathname === '/social-graph' ? 'max-w-4xl' : 'max-w-2xl'}`}>{children}</div>;
}

function App() {
  const pool = useMemo(() => new QueuedPool(), []);
  const [key, setKey] = useState(() => localStorage.getItem('privateKey') ?? '');
  // Null while it isn't known whether there's an extension
  const [nostrExists, setNostrExists] = useState<boolean | null>(() => (window as any).nostr ? true : null);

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

  // Extensions inject window.nostr shortly after load
  useEffect(() => {
    if (nostrExists !== null) return;
    let attempts = 0;
    const checkNostrAvailability = () => {
      const found = !!(window as any).nostr;
      if (found || ++attempts >= 10) {
        setNostrExists(found);
        clearInterval(interval);
      }
    };
    const interval = setInterval(checkNostrAvailability, 50);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (!nostrExists || key) return;
    getNostrPublicKeySafe().then(pk => { if (pk) setKey(pk); });
  }, [nostrExists]);

  useEffect(() => {
    if (nostrExists === null) return;
    if (!key) {
      setViewer(pool, null);
      return;
    }
    let cancelled = false;
    // With an extension, the key can be the public key it gave us
    const pubkey = toPubkey(key);
    (pubkey ? Promise.resolve(pubkey) : getUserPublicKey(nostrExists, key).catch(() => null))
      .then(pk => { if (!cancelled) setViewer(pool, pk); });
    return () => { cancelled = true; };
  }, [pool, nostrExists, key]);

  const isLoggedIn = nostrExists || !!key;
  // With a private key there's no need to wait and see if there's an extension too
  const isReady = nostrExists !== null || validatePrivateKey(key);

  const requireLogin = (page: JSX.Element) => isLoggedIn ? page : (
    <div className="page">
      <EmptyState title="Sign in to see this page">
        <Link to="/generate-key" className="btn-primary inline-block mt-3 text-sm hover:text-white">Join or sign in</Link>
      </EmptyState>
    </div>
  );

  // Called rather than rendered as a component: one defined in here would be a new
  // component each time, so every page would lose its state whenever App updates
  function renderContent() {
    return (
      <div className="min-h-screen md:flex max-w-6xl mx-auto">
        <NavBar keyValue={key} setKey={handleSetKey} pool={pool} isLoggedIn={isReady ? isLoggedIn : null} />
        {/* Start pages afresh when the user signs in or out */}
        <main key={String(isLoggedIn)} className="flex-1 min-w-0 px-4">
          <PageWidth>
            {!isReady ? <FeedPlaceholders /> : <Suspense fallback={<Loading vCentered={false} />}>
            <Routes>
              <Route index element={<Home keyValue={key} pool={pool} nostrExists={nostrExists} />} />
              <Route path="edit-profile" element={requireLogin(<EditProfile keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="profile/:npub" element={<Profile keyValue={key} pool={pool} nostrExists={nostrExists} />} />
              <Route path="profile" element={requireLogin(<Profile keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="notifications" element={requireLogin(<Notifications keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="social-graph" element={requireLogin(<SocialGraph keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="messages" element={requireLogin(<Messages keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="generate-key" element={<GenerateKey isLoggedIn={isLoggedIn} setKeyValue={handleSetKey} keyValue={key} pool={pool} nostrExists={nostrExists} />} />
              <Route path="people-to-follow" element={requireLogin(<PeopleToFollow keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="profile/:npub/followers" element={<Followers keyValue={key} pool={pool} nostrExists={nostrExists} />} />
              <Route path="profile/:npub/following" element={<Following keyValue={key} pool={pool} nostrExists={nostrExists} />} />
              <Route path="conversation/:id" element={requireLogin(<Conversation pool={pool} nostrExists={nostrExists} keyValue={key} />)} />
              <Route path="note/:id" element={<Note pool={pool} nostrExists={nostrExists} keyValue={key} />} />
              <Route path="search" element={<Search pool={pool} nostrExists={nostrExists} keyValue={key} />} />
              <Route path="byo-algorithm" element={requireLogin(<BYOAlgorithm keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="algorithm/:naddr" element={<SharedAlgorithmPage pool={pool} isLoggedIn={isLoggedIn} />} />
            </Routes>
            </Suspense>}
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