import { BoltIcon } from '@heroicons/react/24/solid';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { ZapError } from '../utils/lightning';
import { connectWallet, forgetWallet, getWallet } from '../utils/wallet';
import { showCustomToast } from './CustomToast';

/** Connecting a Lightning wallet, to send zaps without leaving the app. */
export default function WalletSettings({ account }: { account: string }) {
  const [wallet, setWallet] = useState(() => getWallet(account));
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const ref = useRef<HTMLElement>(null);

  useEffect(() => { if (window.location.hash === '#wallet') ref.current?.scrollIntoView(); }, []);

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem('');
    try {
      setWallet(await connectWallet(account, code));
      setCode('');
      showCustomToast('Wallet connected');
    } catch (error) {
      if (!(error instanceof ZapError)) console.error('Error connecting wallet:', error);
      setProblem(error instanceof ZapError ? error.message : "Couldn't connect your wallet. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const disconnect = () => {
    forgetWallet(account);
    setWallet(null);
  };

  return (
    <section ref={ref} id="wallet" aria-label="Wallet" className="card p-6 mt-4">
      <h2 className="flex items-center gap-2 text-base font-bold text-white mb-2"><BoltIcon className="h-5 w-5 text-amber-400" />Wallet for zaps</h2>
      {wallet ? (
        <>
          <p className="text-sm text-gray-300 leading-relaxed mb-4">
            <strong className="text-white">{wallet.name || 'Your wallet'}</strong> is connected, so you can zap people without leaving the app. You always confirm the amount first.
          </p>
          <button type="button" className="btn-secondary text-sm" onClick={disconnect}>Disconnect</button>
          <p className="text-xs text-gray-500 mt-4 leading-relaxed">This makes the browser forget it. To cancel the connection itself, remove it in your wallet too.</p>
        </>
      ) : (
        <form onSubmit={connect}>
          <p className="text-sm text-gray-400 leading-relaxed mb-4">
            Connect a Lightning wallet to zap people without leaving the app. In a wallet that supports Nostr Wallet Connect, such as Alby Hub or Coinos, make a new connection and paste its code here.
          </p>
          <label htmlFor="wallet-code" className="block mb-2 text-sm font-medium text-white">Connection code</label>
          <input id="wallet-code" type="password" className="input-field mb-2" value={code} onChange={event => setCode(event.target.value)}
            placeholder="nostr+walletconnect://..." autoComplete="off" aria-describedby="wallet-help" />
          {problem && <p role="alert" className="text-sm text-red-400 mb-2">{problem}</p>}
          <button type="submit" className="btn-primary text-sm mt-2 disabled:opacity-50" disabled={busy || !code.trim()}>{busy ? 'Connecting...' : 'Connect wallet'}</button>
          <p id="wallet-help" className="text-xs text-gray-500 mt-4 leading-relaxed">
            The code lets this app spend from your wallet, so give the connection a small spending limit. It stays in this browser, and signing out removes it.
          </p>
        </form>
      )}
    </section>
  );
}
