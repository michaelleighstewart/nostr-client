import React, { useState, KeyboardEvent, useEffect, useRef } from 'react';
import { SimplePool, nip19, getPublicKey } from 'nostr-tools';
import { Link } from 'react-router-dom';
import { RELAYS } from '../utils/constants';
import { UserCircleIcon } from '@heroicons/react/24/solid';
import { UserPlusIcon, UserMinusIcon } from '@heroicons/react/24/outline';
import Loading from './Loading';
import { bech32Decoder } from '../utils/helperFunctions';
import { fetchLatest } from '../utils/relayPool';
import { getFollowedPubkeys } from '../utils/profileUtils';
import { showCustomToast } from './CustomToast';
import { handleFollowUnfollow } from '../utils/followUtils';

interface SearchProps {
  pool: SimplePool | null;
  nostrExists: boolean | null;
  keyValue: string;
}

interface ProfileResult {
  npub: string;
  name?: string;
  picture?: string;
  isFollowing: boolean;
}

const Search: React.FC<SearchProps> = ({ pool, nostrExists, keyValue }) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState<ProfileResult[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [currentUserPubkey, setCurrentUserPubkey] = useState<string | null>(null);
  const [followingList, setFollowingList] = useState<string[]>([]);
  const searchSubRef = useRef<ReturnType<SimplePool['subscribeMany']> | null>(null);

  useEffect(() => {
    const fetchCurrentUserPubkey = async () => {
      if (nostrExists) {
        try {
          const pubkey = await (window as any).nostr.getPublicKey();
          setCurrentUserPubkey(pubkey);
        } catch (error) {
          console.warn("Nostr extension error:", (error as Error).message);
          if (keyValue) {
            const skDecoded = bech32Decoder("nsec", keyValue);
            const pubkey = getPublicKey(skDecoded);
            setCurrentUserPubkey(pubkey);
          }
        }
      } else if (keyValue) {
        const skDecoded = bech32Decoder("nsec", keyValue);
        const pubkey = getPublicKey(skDecoded);
        setCurrentUserPubkey(pubkey);
      }
    };

    fetchCurrentUserPubkey();
  }, [nostrExists, keyValue]);

  useEffect(() => {
    const fetchFollowingList = async () => {
      if (!pool || !currentUserPubkey) return;

      setFollowingList(getFollowedPubkeys(await fetchLatest(pool, { kinds: [3], authors: [currentUserPubkey] })));
    };

    fetchFollowingList();
  }, [pool, currentUserPubkey]);

  const handleSearch = async () => {
    if (!pool || !searchTerm) return;

    setIsLoading(true);
    setHasSearched(true);

    try {
      let results: ProfileResult[] = [];

      if (searchTerm.startsWith('npub')) {
        // Search by npub
        let pubkey: string | null = null;
        try {
          const { type, data } = nip19.decode(searchTerm);
          if (type === 'npub') {
            pubkey = data;
          }
        } catch (error) {
          console.log('Not a valid npub');
          setIsLoading(false);
          setSearchResults([]);
          return;
        }

        if (!pubkey) {
          setIsLoading(false);
          setSearchResults([]);
          return;
        }

        searchSubRef.current?.close();
        const sub = pool.subscribeMany(
          RELAYS,
          [
            {
              kinds: [0],
              authors: [pubkey],
            },
          ],
          {
            onevent(event) {
              const profile = JSON.parse(event.content);
              results.push({
                npub: nip19.npubEncode(event.pubkey),
                name: profile.display_name || profile.name,
                picture: profile.picture,
                isFollowing: followingList.includes(event.pubkey),
              });
            },
            oneose() {
              setSearchResults(results);
              setIsLoading(false);
              sub.close();
            },
          }
        );
        searchSubRef.current = sub;
      } else {
        // Search by term using the API
        const response = await fetch(`https://api.nostr.wine/search?query=${encodeURIComponent(searchTerm)}&kind=0`);
        if (!response.ok) {
          throw new Error('Network response was not ok');
        }
        const data = await response.json();
        results = data.data.flatMap((profile: any) => {
          try {
            const content = JSON.parse(profile.content);
            return [{
              npub: nip19.npubEncode(profile.pubkey),
              name: content.display_name || content.name,
              picture: content.picture,
              isFollowing: followingList.includes(profile.pubkey),
            }];
          } catch {
            return []; // skip malformed profiles
          }
        });
        setSearchResults(results);
        setIsLoading(false);
      }
    } catch (error) {
      console.error('Error searching for profile:', error);
      setSearchResults([]);
      setIsLoading(false);
      showCustomToast('Search failed. Please try again.', 'error');
    }
  };

  const handleKeyPress = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      handleSearch();
    }
  };

  const handleFollow = async (pubkey: string) => {
    if (!pool) return;
    const success = await handleFollowUnfollow(pool, nostrExists ?? false, keyValue, pubkey, false, followingList);
    if (success) {
      const pkDecoded = nip19.decode(pubkey).data as string;
      setFollowingList(prevList => [...prevList, pkDecoded.toString()]);
      setSearchResults(prevResults =>
        prevResults.map(result =>
          result.npub === pubkey ? { ...result, isFollowing: true } : result
        )
      );
    }
};

const handleUnfollow = async (pubkey: string) => {
    if (!pool) return;
    const success = await handleFollowUnfollow(pool, nostrExists ?? false, keyValue, pubkey,
        true, followingList);
    if (success) {
        const pkDecoded = nip19.decode(pubkey).data as string;
        setFollowingList(prevList => prevList.filter(pk => pk !== pkDecoded));
        setSearchResults(prevResults =>
          prevResults.map(result => result.npub === pubkey ? { ...result, isFollowing: false } : result)
        );
    }
};

  const showFollowFunctionality = true;

  return (
    <div className="pt-4 pb-20 md:pb-8 px-4">
      <div className="flex mb-4 pb-[32px]">
        <input
          type="text"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          onKeyPress={handleKeyPress}
          placeholder="Enter npub or username"
          className="input-field rounded-r-none flex-grow"
        />
        <button
          onClick={handleSearch}
          className="btn-primary rounded-l-none"
        >
          Search
        </button>
      </div>
      {isLoading ? (
          <div className="h-screen"><Loading vCentered={false} /></div>
      ) : hasSearched && searchResults.length === 0 ? (
        <p className="text-center">No results found</p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 p-4">
          {searchResults.map((result) => (
            <div key={result.npub} className="card flex flex-col items-center justify-between p-[32px] hover:shadow-md transition-shadow h-full">
              <Link
                to={`/profile/${result.npub}`}
                className="flex flex-col items-center"
              >
                <div className="w-[80px] h-[80px] mb-4 overflow-hidden rounded-full">
                  {result.picture ? (
                    <img
                      src={result.picture}
                      alt={result.name || 'Profile'}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <UserCircleIcon className="w-full h-full text-gray-400" />
                  )}
                </div>
                <p className="text-center font-semibold">{result.name || 'Unknown'}</p>
              </Link>
              {showFollowFunctionality && (
                <button
                  onClick={() => result.isFollowing ? handleUnfollow(result.npub) : handleFollow(result.npub)}
                  className={`mt-4 flex items-center justify-center px-8 py-2 rounded ${
                    result.isFollowing ? 'bg-red-500 hover:bg-red-600 text-white' : 'btn-primary'
                  }`}
                >
                  {result.isFollowing ? (
                    <>
                      <UserMinusIcon className="h-5 w-5 mr-2" />
                      Unfollow
                    </>
                  ) : (
                    <>
                      <UserPlusIcon className="h-5 w-5 mr-2" />
                      Follow
                    </>
                  )}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default Search;
