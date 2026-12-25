import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { SimplePool, nip19 } from 'nostr-tools';
import AlgorithmDetails from './AlgorithmDetails';
import Loading from './Loading';
import { PageTitle } from './ui';
import { SharedAlgorithm, fetchFromLink } from '../utils/algoShare';
import { loadMetadata } from '../utils/metadataLoader';
import { useRelaysReady } from '../utils/relayPool';

interface Props {
  pool: SimplePool | null;
  isLoggedIn: boolean;
}

/** What a share link opens: someone's algorithm, to look over and try. */
const SharedAlgorithmPage: React.FC<Props> = ({ pool, isLoggedIn }) => {
  const { naddr = '' } = useParams();
  const navigate = useNavigate();
  const isPoolReady = useRelaysReady(pool);
  const [shared, setShared] = useState<SharedAlgorithm | null>();
  const [owner, setOwner] = useState('');

  useEffect(() => {
    if (!pool || !isPoolReady) return;
    let cancelled = false;
    setShared(undefined);
    setOwner('');
    fetchFromLink(pool, naddr).then(async found => {
      if (cancelled) return;
      setShared(found);
      if (!found?.algorithm) return;
      const { pubkey } = found.event;
      const metadata = await loadMetadata(pool, [pubkey]);
      if (!cancelled) setOwner(metadata[pubkey]?.name ?? '');
    });
    return () => { cancelled = true; };
  }, [pool, isPoolReady, naddr]);

  if (shared === undefined) return <Loading vCentered={false} />;
  const algorithm = shared?.algorithm;
  if (!shared || !algorithm) {
    return (
      <div className="card p-8 mt-4 text-center text-sm text-gray-400">
        <PageTitle title="Shared algorithm" />
        {shared ? 'This algorithm is no longer shared.' : "Couldn't find this algorithm. Check the link, or try again later."}
      </div>
    );
  }

  const npub = nip19.npubEncode(shared.event.pubkey);
  return (
    <div className="page">
      <PageTitle title={algorithm.name} />
      <h1 className="text-lg font-bold break-words">{algorithm.name}</h1>
      <p className="text-sm text-gray-400 mb-4">
        A feed algorithm shared by{' '}
        <Link to={`/profile/${npub}`} className="text-violet-400 hover:text-violet-300">{owner || `${npub.slice(0, 12)}...`}</Link>
      </p>
      <div className="card p-4 sm:p-8 mb-4"><AlgorithmDetails algorithm={algorithm} /></div>
      {isLoggedIn ? (
        <>
          <button onClick={() => navigate('/byo-algorithm', { state: { algorithm } })} className="btn-primary">Try it</button>
          <p className="text-sm text-gray-400 mt-3">See a preview and change anything you like. It's only added when you save it.</p>
        </>
      ) : (
        <>
          <Link to="/generate-key" className="btn-primary text-sm">Sign up or sign in</Link>
          <p className="text-sm text-gray-400 mt-4">To use this algorithm, sign in and then open this link again.</p>
        </>
      )}
    </div>
  );
};

export default SharedAlgorithmPage;
