import { SimplePool } from 'nostr-tools';
import { FormEvent, useState } from 'react';
import { User } from '../utils/interfaces';
import { wordsInNote } from '../utils/interests';
import { addTopics } from '../utils/topics';
import { Direction, applyTuning, nameToTune } from '../utils/tuning';
import { showCustomToast } from './CustomToast';
import { Dialog } from './ui';

interface Props {
  direction: Direction;
  note: { id: string; content: string; tags: string[][] };
  user: User;
  viewer: string;
  account: { pool: SimplePool | null; nostrExists: boolean | null; keyValue: string };
  onClose: () => void;
}

/** Asks what it is about a note that the user wants more or less of, and changes their algorithm to match. */
export default function TuneDialog({ direction, note, user, viewer, account, onClose }: Props) {
  const [topics] = useState(() => wordsInNote(note));
  const [{ name, isNew }] = useState(() => nameToTune(viewer));
  const [chosen, setChosen] = useState<string[]>([]);
  const [person, setPerson] = useState(topics.length === 0);
  const [typed, setTyped] = useState('');
  const isMore = direction === 'more';
  const wanted = addTopics(chosen, typed);
  const canSave = (person || wanted.length > 0) && !!account.pool;

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!account.pool || !canSave) return;
    onClose();
    applyTuning({ ...account, pool: account.pool, pubkey: viewer }, note, { direction, person: person ? user.pubkey : undefined, topics: wanted })
      .then(({ synced }) => {
        const done = isNew ? `Started your own algorithm, "${name}"` : `Updated "${name}"`;
        if (synced) showCustomToast(done);
        else showCustomToast(`${done} in this browser, but couldn't update your Nostr account.`, 'error');
      })
      .catch(error => {
        console.error('Error adjusting algorithm:', error);
        showCustomToast("Couldn't change your algorithm. Please try again.", 'error');
      });
  };

  return (
    <Dialog title={isMore ? 'More like this' : 'Less like this'} onClose={onClose}>
      <form onSubmit={save}>
        <p className="text-sm text-gray-400 mb-3">What do you want {isMore ? 'more' : 'less'} of?</p>
        <div className="flex flex-wrap gap-2 mb-4">
          <button type="button" aria-pressed={person} onClick={() => setPerson(!person)} className={`tab max-w-full truncate ${person ? 'tab-active' : ''}`}>
            {isMore ? 'More' : 'Less'} from {user.name}
          </button>
          {topics.map(topic => {
            const on = chosen.includes(topic);
            return (
              <button
                key={topic} type="button" aria-pressed={on} className={`tab max-w-full truncate ${on ? 'tab-active' : ''}`}
                onClick={() => setChosen(on ? chosen.filter(other => other !== topic) : [...chosen, topic])}
              >
                {isMore ? 'More about' : 'Nothing about'} {topic}
              </button>
            );
          })}
        </div>
        <label htmlFor="tune-topic" className="block text-sm text-gray-300 mb-1.5">{isMore ? 'Another topic' : 'Hide another topic'}</label>
        <input
          id="tune-topic" type="text" value={typed} onChange={event => setTyped(event.target.value)}
          className="input-field mb-4" placeholder="A word, phrase or #hashtag" autoCapitalize="none" autoComplete="off"
        />
        <p className="text-xs text-gray-400 mb-5">
          {isNew
            ? `This starts your own algorithm, "${name}", which you can change or delete under Algorithms.`
            : `This changes "${name}". You can undo it under Algorithms.`}
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary text-sm" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary text-sm disabled:opacity-50" disabled={!canSave}>Save</button>
        </div>
      </form>
    </Dialog>
  );
}
