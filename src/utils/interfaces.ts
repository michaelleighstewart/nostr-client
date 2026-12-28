export interface User {
    name: string;
    image: string | undefined;
    pubkey: string;
    nip05: string | undefined;
}

export type ExtendedEvent = {
  id: string;
  pubkey: string;
  created_at: number;
  deleted: boolean;
  content: string;
  tags: string[][];
  repostedEvent: ExtendedEvent | null;
  repliedEvent: ExtendedEvent | null;
  rootEvent: ExtendedEvent | null;
}

/** Why a note is in the feed */
export interface ConnectionInfo {
  /** Steps from the user: 1 is someone they follow. Missing if there is no known link. */
  degree?: number;
  connectedThrough?: {
    name: string;
    picture: string;
  };
  /** What the user's algorithm ranked the note on, strongest first */
  reasons?: string[];
}

export interface Metadata {
  name?: string;
  about?: string;
  picture?: string;
  nip05?: string;
  lud16?: string;
  /** The account says it's automated */
  bot?: boolean;
}

export interface Reaction {
  id: string;
  liker_pubkey: string;
  type: string;
  sig: string;
}


export interface Reply {
  id: string;
  content: string;
  pubkey: string;
  created_at: number;
  tags: string[][];
  hashtags: string[];
  reactions: Reaction[];
  replies: Reply[];
}

export interface ProfileData {
  name?: string;
  about?: string;
  picture?: string;
  nip05?: string;
}