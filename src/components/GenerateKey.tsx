import { ClipboardDocumentIcon, EyeIcon, EyeSlashIcon } from '@heroicons/react/24/outline';
import { SimplePool, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { FormEvent, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { markAccountCreated } from '../utils/followUtils';
import { UploadError, uploadFile, validatePrivateKey } from '../utils/helperFunctions';
import { useViewer } from '../utils/noteStats';
import { INBOX_LIST_KIND, RELAY_LIST_KIND, publishList } from '../utils/relayLists';
import { publishEvent, signEvent } from '../utils/relayPool';
import { showCustomToast } from './CustomToast';
import ConnectExtension from './ConnectExtension';
import { Avatar, PageHeader } from './ui';
import WalletSettings from './WalletSettings';

interface GenerateKeyProps {
  setKeyValue: (value: string) => void;
  keyValue: string;
  pool: SimplePool | null;
  nostrExists: boolean | null;
  isLoggedIn: boolean;
  /** Only when there's a browser extension */
  connectExtension?: () => Promise<boolean>;
}

const DEFAULT_PICTURE = 'https://ghostcopywrite-uploads.s3.us-west-2.amazonaws.com/ostrich.png';

/** Joining or signing in, and then the user's keys. */
export default function GenerateKey({ isLoggedIn, ...props }: GenerateKeyProps) {
  return <div className="page">{isLoggedIn ? <Keys keyValue={props.keyValue} /> : <Join {...props} />}</div>;
}

function Join({ setKeyValue, pool, connectExtension }: Omit<GenerateKeyProps, 'isLoggedIn'>) {
  const [tab, setTab] = useState<'create' | 'sign-in'>('create');
  return (
    <div className="max-w-md mx-auto">
      <PageHeader title="Join the conversation" />
      {connectExtension && (
        <div className="card p-6 mb-4">
          <p className="text-sm text-gray-300 mb-4">You have a Nostr browser extension, which can sign you in.</p>
          <ConnectExtension connect={connectExtension} />
        </div>
      )}
      <div className="card p-6">
        <div className="flex gap-2 mb-6">
          <button type="button" aria-pressed={tab === 'create'} onClick={() => setTab('create')} className={`tab flex-1 ${tab === 'create' ? 'tab-active' : ''}`}>Create account</button>
          <button type="button" aria-pressed={tab === 'sign-in'} onClick={() => setTab('sign-in')} className={`tab flex-1 ${tab === 'sign-in' ? 'tab-active' : ''}`}>Sign in</button>
        </div>
        {tab === 'create' ? <Create setKeyValue={setKeyValue} pool={pool} /> : <SignIn setKeyValue={setKeyValue} />}
      </div>
    </div>
  );
}

function Create({ setKeyValue, pool }: { setKeyValue: (value: string) => void; pool: SimplePool | null }) {
  const nsec = useMemo(() => nip19.nsecEncode(generateSecretKey()), []);
  const [name, setName] = useState('');
  const [picture, setPicture] = useState(DEFAULT_PICTURE);
  const [uploading, setUploading] = useState(false);
  const [creating, setCreating] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    try {
      setPicture(await uploadFile(file, false, nsec));
    } catch (error) {
      console.error('Error uploading picture:', error);
      showCustomToast(error instanceof UploadError ? error.message : 'Failed to upload picture. Please try again.', 'error');
    } finally {
      setUploading(false);
    }
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    setCreating(true);
    try {
      await publishEvent(pool, await signEvent({
        kind: 0,
        created_at: Math.floor(Date.now() / 1000),
        tags: [],
        content: JSON.stringify({ name: name.trim(), picture })
      }, false, nsec));
      // Worth having, but not worth failing over. The app offers them again.
      await Promise.allSettled([RELAY_LIST_KIND, INBOX_LIST_KIND].map(kind => publishList({ pool, nostrExists: false, keyValue: nsec }, kind as typeof RELAY_LIST_KIND)));
      markAccountCreated(getPublicKey(nip19.decode(nsec).data as Uint8Array));
      // First, because signing in starts the page afresh
      navigate('/generate-key?welcome=1', { replace: true });
      setKeyValue(nsec);
    } catch (error) {
      console.error('Error creating account:', error);
      showCustomToast("Couldn't create your account. Please try again.", 'error');
      setCreating(false);
    }
  };

  return (
    <form onSubmit={create}>
      <div className="flex items-center gap-4 mb-5">
        <Avatar src={picture} name={name} size="xl" />
        <input type="file" accept="image/*" className="hidden" ref={fileRef} onChange={event => upload(event.target.files?.[0])} />
        <button type="button" className="btn-secondary text-sm" disabled={uploading} onClick={() => fileRef.current?.click()}>
          {uploading ? 'Uploading...' : 'Choose picture'}
        </button>
      </div>
      <label htmlFor="name" className="block mb-2 text-sm font-medium text-white">Name</label>
      <input id="name" className="input-field mb-5" value={name} onChange={event => setName(event.target.value)} placeholder="What should people call you?" autoComplete="nickname" maxLength={60} required />
      <button type="submit" className="btn-primary w-full disabled:opacity-50" disabled={creating || uploading || !name.trim()}>
        {creating ? 'Creating...' : 'Create account'}
      </button>
      <p className="text-xs text-gray-500 mt-4 leading-relaxed">No email or phone number needed. You'll get a private key, which works in every Nostr app.</p>
    </form>
  );
}

function SignIn({ setKeyValue }: { setKeyValue: (value: string) => void }) {
  const [draft, setDraft] = useState('');
  const navigate = useNavigate();
  const trimmed = draft.trim();
  const problem = !trimmed || validatePrivateKey(trimmed) ? ''
    : trimmed.startsWith('npub') ? "That's your public key. Signing in needs the private one, which starts with nsec."
      : trimmed.length >= 63 || !'nsec1'.startsWith(trimmed.slice(0, 5)) ? "That isn't a valid private key. It should start with nsec." : '';

  const signIn = (event: FormEvent) => {
    event.preventDefault();
    if (!validatePrivateKey(trimmed)) return;
    navigate('/', { replace: true });
    setKeyValue(trimmed);
  };

  return (
    <form onSubmit={signIn}>
      <label htmlFor="nsec" className="block mb-2 text-sm font-medium text-white">Private key</label>
      <input id="nsec" type="password" className="input-field mb-2" value={draft} onChange={event => setDraft(event.target.value)} placeholder="nsec1..." autoComplete="current-password" aria-describedby="nsec-help" autoFocus />
      {problem && <p className="text-sm text-red-400 mb-2">{problem}</p>}
      <button type="submit" className="btn-primary w-full mt-3 disabled:opacity-50" disabled={!validatePrivateKey(trimmed)}>Sign in</button>
      <p id="nsec-help" className="text-xs text-gray-500 mt-4 leading-relaxed">
        Your key stays in this browser and is never sent anywhere. Safer still, a browser extension such as Alby or nos2x can hold it for you, and you'll be signed in automatically.
      </p>
    </form>
  );
}

function Keys({ keyValue }: { keyValue: string }) {
  const [params] = useSearchParams();
  const isNew = params.has('welcome');
  const viewer = useViewer();
  const hasPrivateKey = validatePrivateKey(keyValue);
  const pubkey = hasPrivateKey ? getPublicKey(nip19.decode(keyValue).data as Uint8Array) : viewer;
  const [visible, setVisible] = useState(false);

  return (
    <>
      <PageHeader title={isNew ? 'Welcome to Nostr!' : 'Your keys and wallet'} />
      {isNew && (
        <div className="card flex items-center gap-4 p-4 mb-4 !border-violet-500">
          <img src="/ostrich.png" alt="" className="h-16 w-16 object-contain flex-shrink-0" />
          <p className="text-sm text-gray-200 leading-relaxed">
            Your account is ready. <strong className="text-white">Save your private key somewhere safe now</strong>, such as a password manager. It's the only way back in, and nobody can reset it.
          </p>
        </div>
      )}
      <div className="card p-6 space-y-6">
        {hasPrivateKey ? (
          <KeyField
            label="Private key" value={keyValue} hidden={!visible} onToggle={() => setVisible(!visible)}
            help="Like a password. Anyone who has it can post as you, so never share it."
          />
        ) : (
          <p className="text-sm text-gray-400">Your browser extension holds your private key, so this site never sees it.</p>
        )}
        {pubkey && <KeyField label="Public key" value={nip19.npubEncode(pubkey)} help="Share this so people can find you." />}
      </div>
      {!isNew && pubkey && <WalletSettings key={pubkey} account={pubkey} />}
      {isNew && (
        <Link to="/people-to-follow" className="btn-primary block text-center mt-4 hover:text-white">I've saved it. Find people to follow</Link>
      )}
    </>
  );
}

function KeyField({ label, value, help, hidden, onToggle }: { label: string; value: string; help: string; hidden?: boolean; onToggle?: () => void }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      showCustomToast(`${label} copied`, 'success');
    } catch {
      showCustomToast("Couldn't copy. Select the key and copy it yourself.", 'error');
    }
  };
  return (
    <div>
      <label className="block mb-2 text-sm font-medium text-white" htmlFor={label}>{label}</label>
      <div className="flex gap-1">
        <input id={label} type={hidden ? 'password' : 'text'} className="input-field font-mono !text-xs" value={value} readOnly autoComplete="off" />
        {onToggle && (
          <button type="button" onClick={onToggle} className="btn-ghost p-2" aria-label={hidden ? 'Show' : 'Hide'} title={hidden ? 'Show' : 'Hide'}>
            {hidden ? <EyeIcon className="h-5 w-5" /> : <EyeSlashIcon className="h-5 w-5" />}
          </button>
        )}
        <button type="button" onClick={copy} className="btn-ghost p-2" aria-label={`Copy ${label.toLowerCase()}`} title="Copy">
          <ClipboardDocumentIcon className="h-5 w-5" />
        </button>
      </div>
      <p className="text-xs text-gray-500 mt-2">{help}</p>
    </div>
  );
}
