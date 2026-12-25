import { useEffect, useRef, useState } from 'react';

const PATIENCE = 5000;

/** Asks the browser extension who the user is. They're signed in as soon as it answers. */
export default function ConnectExtension({ connect }: { connect: () => Promise<boolean> }) {
  const [status, setStatus] = useState<'idle' | 'asking' | 'refused' | 'slow'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);

  const ask = async () => {
    setStatus('asking');
    // Some never answer when they're locked or their window is closed
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setStatus('slow'), PATIENCE);
    const connected = await connect();
    clearTimeout(timer.current);
    if (!connected) setStatus('refused');
  };

  return (
    <div>
      <button type="button" className="btn-primary text-sm disabled:opacity-50" disabled={status === 'asking'} onClick={ask}>
        {status === 'asking' ? 'Asking your extension...' : 'Sign in with extension'}
      </button>
      {(status === 'refused' || status === 'slow') && (
        <p role="alert" className="text-sm text-red-400 mt-3">
          {status === 'refused' ? "Your extension didn't allow it." : "Your extension isn't answering."} Open it, check it's unlocked and has an account, then try again.
        </p>
      )}
    </div>
  );
}
