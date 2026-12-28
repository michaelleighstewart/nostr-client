import { BoltIcon } from '@heroicons/react/24/solid';
import { SimplePool } from 'nostr-tools';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Account } from '../utils/followUtils';
import { PayDetails, ZapError, fetchPayDetails } from '../utils/lightning';
import { addZap, useViewer } from '../utils/noteStats';
import { PaymentUnknownError } from '../utils/wallet';
import { AMOUNTS, MAX_MESSAGE, Zap, canSeePayment, createZap, getPayer, getUsualAmount, rememberAmount, watchPayment } from '../utils/zaps';
import { confirmSigner } from '../utils/zapTrust';
import { showCustomToast } from './CustomToast';
import { Dialog } from './ui';

interface Props {
  /** Lightning address */
  address: string;
  recipient: string;
  name: string;
  /** Without one, the zap is for the person */
  noteId?: string;
  pool: SimplePool | null;
  account: Account;
  onClose: () => void;
}

const inSats = (sats: number) => `${sats.toLocaleString('en')} ${sats === 1 ? 'sat' : 'sats'}`;
const explain = (error: unknown) => {
  if (error instanceof ZapError) return error.message;
  console.error('Error sending zap:', error);
  return 'Something went wrong. Please try again.';
};

/** Chooses an amount, then pays from the user's wallet or shows an invoice to pay from any other. */
export default function ZapDialog({ address, recipient, name, noteId, pool, account, onClose }: Props) {
  const viewer = useViewer();
  const [payer] = useState(() => getPayer(viewer));
  const [details, setDetails] = useState<PayDetails | null>(null);
  const [usual] = useState(getUsualAmount);
  const [sats, setSats] = useState(usual);
  const [custom, setCustom] = useState(AMOUNTS.includes(usual) ? '' : String(usual));
  const [message, setMessage] = useState('');
  const [step, setStep] = useState<'choose' | 'preparing' | 'paying' | 'stuck' | 'invoice'>('choose');
  const [problem, setProblem] = useState('');
  // Kept for every attempt, because an invoice can only ever be paid once
  const [zap, setZap] = useState<Zap | null>(null);
  const done = useRef(false);
  const isOpen = useRef(false);
  useEffect(() => {
    isOpen.current = true;
    return () => { isOpen.current = false; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchPayDetails(address).then(
      found => { if (!cancelled) setDetails(found); },
      error => { if (!cancelled) setProblem(explain(error)); }
    );
    return () => { cancelled = true; };
  }, [address]);

  const finish = useCallback((paid: Zap) => {
    // The wallet and the receipt can both say so
    if (done.current) return;
    done.current = true;
    rememberAmount(paid.sats);
    if (paid.receiptKey) {
      confirmSigner(address, paid.receiptKey);
      if (noteId) addZap(noteId, paid.receiptKey, paid.bolt11, paid.sats, message.trim());
    }
    showCustomToast(`You zapped ${name} ${inSats(paid.sats)}!`);
    onClose();
  }, [address, name, noteId, message, onClose]);

  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => zap ? watchPayment(pool, zap, () => finishRef.current(zap)) : undefined, [pool, zap]);

  const pay = async (created: Zap) => {
    if (!payer) {
      setStep('invoice');
      return;
    }
    setStep('paying');
    setProblem('');
    try {
      // Carries on if the dialog is closed
      await payer.pay(created.bolt11);
      finish(created);
    } catch (error) {
      if (done.current) return;
      const unknown = error instanceof PaymentUnknownError;
      if (!isOpen.current) {
        showCustomToast(unknown ? `Your wallet hasn't said whether it zapped ${name}. Check your wallet.` : `${name} wasn't zapped. ${explain(error)}`, 'error');
        return;
      }
      setProblem(unknown
        ? "Your wallet hasn't said whether it paid. Check your wallet first. Trying again is safe, as this zap can only be paid once."
        : explain(error));
      setStep('stuck');
    }
  };

  const outOfRange = details && sats > 0 && (sats < details.min || sats > details.max)
    ? `${name} accepts between ${inSats(details.min)} and ${inSats(details.max)}.` : '';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!details || step !== 'choose') return;
    setStep('preparing');
    setProblem('');
    try {
      const created = await createZap(account, details, recipient, noteId ?? null, sats, message.trim());
      setZap(created);
      await pay(created);
    } catch (error) {
      setProblem(explain(error));
      setStep('choose');
    }
  };

  if (step === 'invoice' && zap) {
    return (
      <Dialog title={`Zap ${name} ${inSats(zap.sats)}`} onClose={onClose}>
        <InvoiceView zap={zap} />
        <div className="flex items-center justify-between gap-3 mt-5">
          <Link to="/generate-key#wallet" className="text-sm text-violet-400 hover:text-violet-300">Connect a wallet to skip this step</Link>
          <button type="button" className="btn-secondary text-sm" onClick={onClose}>{canSeePayment(zap) ? 'Cancel' : 'Done'}</button>
        </div>
      </Dialog>
    );
  }

  if (step === 'paying' || (step === 'stuck' && zap)) {
    return (
      <Dialog title={`Zap ${name} ${inSats(sats)}`} onClose={onClose}>
        {step === 'paying' ? (
          <div className="flex items-center gap-3 py-4" role="status">
            <BoltIcon className="h-6 w-6 text-amber-400 animate-pulse flex-shrink-0" />
            <p className="text-sm text-gray-300">Paying with {payer?.name}. You can close this and carry on.</p>
          </div>
        ) : (
          <>
            <p role="alert" className="text-sm text-gray-300 leading-relaxed mb-5">{problem}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="btn-ghost text-sm px-3 py-2" onClick={onClose}>Close</button>
              <button type="button" className="btn-secondary text-sm" onClick={() => setStep('invoice')}>Pay another way</button>
              <button type="button" className="btn-primary text-sm" onClick={() => zap && pay(zap)}>Try again</button>
            </div>
          </>
        )}
      </Dialog>
    );
  }

  const busy = step === 'preparing';
  const choose = (amount: number, typed = '') => {
    setSats(amount);
    setCustom(typed);
    // Without details, the problem is with the person's address rather than the amount
    if (details) setProblem('');
  };
  return (
    <Dialog title={`Zap ${name}`} onClose={onClose}>
      <form onSubmit={submit}>
        <p className="text-sm text-gray-400 mb-4">
          {noteId ? 'Tip them for this note' : 'Send them a tip'} in sats, the small change of Bitcoin.
        </p>
        <fieldset disabled={busy}>
          <legend className="sr-only">Amount</legend>
          <div className="grid grid-cols-3 gap-2 mb-4">
            {AMOUNTS.map(amount => (
              <button key={amount} type="button" aria-pressed={!custom && sats === amount} onClick={() => choose(amount)}
                className={`tab !py-2.5 tabular-nums ${!custom && sats === amount ? 'tab-active' : ''}`}>
                {amount.toLocaleString('en')}
              </button>
            ))}
            <input
              inputMode="numeric" aria-label="Another amount, in sats" placeholder="Other" value={custom} maxLength={9}
              onChange={event => { const digits = event.target.value.replace(/\D/g, '').replace(/^0+/, ''); choose(Number(digits), digits); }}
              className="input-field text-center tabular-nums"
            />
          </div>
          <label htmlFor="zap-message" className="sr-only">Message</label>
          <input id="zap-message" className="input-field mb-2" placeholder="Add a message (optional)" value={message} maxLength={MAX_MESSAGE} onChange={event => setMessage(event.target.value)} />
        </fieldset>
        <p className="text-xs text-gray-500 mb-4">
          {details && !details.receiptKey
            ? "Their wallet doesn't support public zaps, so this will be a private payment."
            : 'Zaps are public. Anyone can see who sent one, how much, and the message.'}
        </p>
        {(problem || outOfRange) && <p role="alert" className="text-sm text-red-400 mb-4">{problem || outOfRange}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary text-sm" onClick={onClose}>Cancel</button>
          <button type="submit" disabled={busy || !details || !sats || !!outOfRange} className="btn-primary flex items-center gap-2 text-sm disabled:opacity-50">
            <BoltIcon className="h-4 w-4" />
            {busy ? 'Getting ready...' : sats ? `Zap ${inSats(sats)}` : 'Zap'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function InvoiceView({ zap }: { zap: Zap }) {
  const [path, setPath] = useState<{ d: string; size: number } | null>(null);
  const link = `lightning:${zap.bolt11}`;

  useEffect(() => {
    let cancelled = false;
    import('qrcode-generator').then(({ default: qrcode }) => {
      const code = qrcode(0, 'L');
      // Capitals make for a simpler code
      code.addData(link.toUpperCase(), 'Alphanumeric');
      code.make();
      const size = code.getModuleCount();
      let d = '';
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (code.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
      if (!cancelled) setPath({ d, size });
    }).catch(error => console.error('Error drawing the QR code:', error));
    return () => { cancelled = true; };
  }, [link]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(zap.bolt11);
      showCustomToast('Invoice copied');
    } catch {
      showCustomToast("Couldn't copy the invoice", 'error');
    }
  };

  return (
    <>
      <p className="text-sm text-gray-300 mb-4">Scan this with a Lightning wallet, or open it in one on this device.</p>
      <div className="bg-white rounded-lg p-4 mx-auto mb-4 w-64 h-64">
        {path && (
          <svg viewBox={`0 0 ${path.size} ${path.size}`} role="img" aria-label="QR code of the invoice" shapeRendering="crispEdges" className="w-full h-full">
            <path d={path.d} fill="#000" />
          </svg>
        )}
      </div>
      <div className="flex justify-center gap-2">
        <a href={link} className="btn-primary text-sm hover:text-white">Open wallet</a>
        <button type="button" className="btn-secondary text-sm" onClick={copy}>Copy invoice</button>
      </div>
      {canSeePayment(zap) && <p role="status" className="text-xs text-gray-500 text-center mt-4 animate-pulse">Waiting for your payment...</p>}
    </>
  );
}
