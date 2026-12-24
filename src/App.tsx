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
import { Suspense, lazy, useState, useEffect, useLayoutEffect, useMemo, useCallback } from "react";

import { QueuedPool, toPubkey } from './utils/relayPool';
import { getNostrPublicKeySafe, getUserPublicKey } from './utils/profileUtils';
import { setViewer } from './utils/noteStats';
import { safeSetItem } from './utils/cachingUtils';
import { ToastContainer } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import Loading from './components/Loading';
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

function App() {
  const pool = useMemo(() => new QueuedPool(), []);
  const [key, setKey] = useState(() => localStorage.getItem('privateKey') ?? '');
  const [nostrExists, setNostrExists] = useState<boolean | null>(null);

  const handleSetKey = useCallback((value: string) => {
    if (validatePrivateKey(value)) {
      safeSetItem('privateKey', value);
    }
    setKey(value);
  }, []);

  // Extensions inject window.nostr shortly after load
  useEffect(() => {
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

  const isLoggedIn = useMemo(() => nostrExists || !!key, [nostrExists, key]);

  const requireLogin = (page: JSX.Element) => isLoggedIn ? page : (
    <div className="card p-8 mt-4 text-center">
      <p className="text-sm text-gray-400 mb-4">Sign in to see this page.</p>
      <Link to="/generate-key" className="btn-primary text-sm">Sign up or sign in</Link>
    </div>
  );

  // Called rather than rendered as a component: one defined in here would be a new
  // component each time, so every page would lose its state whenever App updates
  function renderContent() {
    if (!pool) return (<Loading vCentered={false}></Loading>)
    if (nostrExists === null) return (<Loading vCentered={false}></Loading>)

      return (
        <div className="min-h-screen">
          <NavBar keyValue={key} setKey={handleSetKey} nostrExists={nostrExists} pool={pool} isLoggedIn={isLoggedIn} />
          {/* Start pages afresh when the user signs in or out */}
          <main key={String(isLoggedIn)} className="max-w-2xl mx-auto px-4">
            <Suspense fallback={<Loading vCentered={false} />}>
            <Routes>
              <Route index element={<Home keyValue={key} pool={pool} nostrExists={nostrExists} />} />
              <Route path="edit-profile" element={requireLogin(<EditProfile keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="profile/:npub" element={<Profile keyValue={key} pool={pool} nostrExists={nostrExists} />} />
              <Route path="profile" element={requireLogin(<Profile keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="profile/:npub/following" element={<Following pool={pool} />} />
              <Route path="notifications" element={requireLogin(<Notifications keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="social-graph" element={requireLogin(<SocialGraph keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="messages" element={requireLogin(<Messages keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="generate-key" element={<GenerateKey isLoggedIn={isLoggedIn} setKeyValue={handleSetKey} keyValue={key} pool={pool} nostrExists={nostrExists} />} />
              <Route path="people-to-follow" element={requireLogin(<PeopleToFollow keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="profile/:npub/followers" element={<Followers keyValue={key} pool={pool} nostrExists={nostrExists} />} />
              <Route path="profile/:npub/following" element={<Following pool={pool} />} />
              <Route path="conversation/:id" element={requireLogin(<Conversation pool={pool} nostrExists={nostrExists} keyValue={key} />)} />
              <Route path="note/:id" element={<Note pool={pool} nostrExists={nostrExists} keyValue={key} />} />
              <Route path="search" element={<Search pool={pool} nostrExists={nostrExists} keyValue={key} />} />
              <Route path="byo-algorithm" element={requireLogin(<BYOAlgorithm keyValue={key} pool={pool} nostrExists={nostrExists} />)} />
              <Route path="algorithm/:naddr" element={<SharedAlgorithmPage pool={pool} isLoggedIn={isLoggedIn} />} />
            </Routes>
            </Suspense>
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