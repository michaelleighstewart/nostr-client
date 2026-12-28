const DEFAULT_RELAYS = [
  //"wss://relay.ghostcopywrite.com",
  "wss://relay.snort.social",
  "wss://relay.damus.io",
  "wss://relay.primal.net",
  "wss://nos.lol"
];

// VITE_RELAYS (comma-separated) points a dev build at other relays, e.g. a local one
export const RELAYS: string[] = import.meta.env.VITE_RELAYS?.split(',') ?? DEFAULT_RELAYS;

/** These collect the lists saying which relays people use. Test setups never touch the real ones. */
export const INDEX_RELAYS: string[] = import.meta.env.VITE_INDEX_RELAYS?.split(',')
  ?? (import.meta.env.VITE_RELAYS ? [] : ["wss://purplepag.es", "wss://relay.nos.social", "wss://indexer.coracle.social"]);
