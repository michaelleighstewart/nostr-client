import { openWaitingMessages, useInbox } from '../utils/privateMessages';

/** Browser extensions can ask about every message, so it's up to the user when that starts. */
export default function WaitingMessages({ pubkey }: { pubkey: string }) {
  const { waiting } = useInbox();
  if (waiting === 0) return null;
  return (
    <section className="card flex flex-wrap items-center gap-3 p-4 mb-4">
      <p className="text-sm text-gray-300 flex-1 min-w-[12rem]">
        {waiting === 1 ? 'A private message is' : `${waiting} private messages are`} waiting to be opened. Your browser extension may ask you to approve this.
      </p>
      <button type="button" className="btn-secondary text-sm" onClick={() => openWaitingMessages(pubkey)}>Open</button>
    </section>
  );
}
