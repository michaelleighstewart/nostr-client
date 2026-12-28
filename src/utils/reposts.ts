import { Event, verifyEvent } from 'nostr-tools';

/** A repost carries a copy of the note, which could be forged, so only trust it if the signature holds. */
export function embeddedNote(repost: Event): Event | null {
  try {
    const note = JSON.parse(repost.content);
    return note.id === repost.tags.find(tag => tag[0] === 'e')?.[1] && verifyEvent(note) ? note : null;
  } catch {
    return null;
  }
}
