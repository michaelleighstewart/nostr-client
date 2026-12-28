import { createHash } from 'node:crypto';

// The same as in src/utils/constants.ts
const RELAYS = ['wss://relay.snort.social', 'wss://relay.damus.io', 'wss://relay.primal.net', 'wss://nos.lol'];
/** Crawlers give up after a few seconds, so a plain preview in time is better than a full one too late */
const TIMEOUT = 2500;
/** How long to wait for a newer profile once one has been found */
const GRACE = 400;
const MAX_TITLE = 80;
const MAX_DESCRIPTION = 200;

const HEX = /^[0-9a-f]{64}$/;
const BECH32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

/** Reads the 32-byte ID in an npub, nprofile, note or nevent, or accepts it in hex. */
export function toHexId(text, kinds) {
  if (HEX.test(text)) return text;
  const [, prefix, data] = /^([a-z]+)1([a-z0-9]+)$/.exec(text) ?? [];
  if (!kinds.includes(prefix) || text.length > 1000) return null;
  const words = [...data].map(letter => BECH32.indexOf(letter));
  if (words.includes(-1) || !hasValidChecksum(prefix, words)) return null;
  const bytes = [];
  let bits = 0;
  let value = 0;
  for (const word of words.slice(0, -6)) {
    value = ((value << 5) | word) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }
  const hex = from => Buffer.from(bytes.slice(from, from + 32)).toString('hex');
  if (prefix === 'npub' || prefix === 'note') return HEX.test(hex(0)) ? hex(0) : null;
  // The others are a list of type, length and value
  for (let i = 0; i + 2 <= bytes.length; i += 2 + bytes[i + 1]) {
    if (bytes[i] === 0 && bytes[i + 1] === 32) return HEX.test(hex(i + 2)) ? hex(i + 2) : null;
  }
  return null;
}

function hasValidChecksum(prefix, words) {
  const codes = [...prefix].map(letter => letter.charCodeAt(0));
  let sum = 1;
  for (const word of [...codes.map(code => code >> 5), 0, ...codes.map(code => code & 31), ...words]) {
    const top = sum >>> 25;
    sum = ((sum & 0x1ffffff) << 5) ^ word;
    [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((part, i) => { if ((top >> i) & 1) sum ^= part; });
  }
  return (sum >>> 0) === 1;
}

/** Whether the contents are what the ID was made from, as a relay could send anything. */
function isGenuine(event) {
  const { id, pubkey, created_at, kind, tags, content } = event;
  return createHash('sha256').update(JSON.stringify([0, pubkey, created_at, kind, tags, content])).digest('hex') === id;
}

/** The newest match on any relay, or null. */
export function findEvent(filter, wait = 0) {
  return new Promise(resolve => {
    let newest = null;
    let left = RELAYS.length;
    let grace;
    const sockets = [];
    const finish = () => {
      clearTimeout(timer);
      clearTimeout(grace);
      sockets.forEach(socket => { try { socket.close(); } catch { /* never opened */ } });
      resolve(newest);
    };
    const timer = setTimeout(finish, TIMEOUT);
    for (const url of RELAYS) {
      let done = false;
      const end = () => {
        if (done) return;
        done = true;
        if (--left === 0) finish();
      };
      const socket = new WebSocket(url);
      sockets.push(socket);
      socket.onopen = () => socket.send(JSON.stringify(['REQ', 'preview', { ...filter, limit: 1 }]));
      socket.onerror = end;
      socket.onclose = end;
      socket.onmessage = ({ data }) => {
        try {
          const [type, , event] = JSON.parse(data);
          if (type === 'EOSE' || type === 'CLOSED') end();
          if (type !== 'EVENT' || !matches(event, filter) || !isGenuine(event)) return;
          if (!newest || event.created_at > newest.created_at) newest = event;
          grace ??= setTimeout(finish, wait);
        } catch { /* not something a relay should send */ }
      };
    }
  });
}

const matches = (event, { ids, authors, kinds }) =>
  (!ids || ids.includes(event.id)) && (!authors || authors.includes(event.pubkey)) && kinds.includes(event.kind);

async function findProfile(pubkey) {
  const event = await findEvent({ kinds: [0], authors: [pubkey] }, GRACE);
  try {
    const { name, display_name, about, picture } = JSON.parse(event.content);
    const text = value => typeof value === 'string' ? value.trim() : '';
    return { name: text(name) || text(display_name), about: text(about), picture: text(picture) };
  } catch {
    return null;
  }
}

const escapeHtml = text => text.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);

function shorten(text, length) {
  const letters = [...text.replace(/\s+/g, ' ').trim()];
  return letters.length > length ? `${letters.slice(0, length - 1).join('').trimEnd()}…` : letters.join('');
}

const toPlainText = content => content
  .replace(/https?:\/\/\S+/g, '')
  .replace(/nostr:(?:npub|nprofile)1\w+/g, '@…')
  .replace(/nostr:\w+/g, '');

const isPicture = url => /^https:\/\/[^\s"'<>]+$/.test(url ?? '');

async function describeNote(id) {
  const note = await findEvent({ kinds: [1], ids: [id] });
  if (!note) return { title: 'A post on Nostr', complete: false };
  const author = await findProfile(note.pubkey);
  const title = author?.name ? `${shorten(author.name, MAX_TITLE)} on Nostr` : 'A post on Nostr';
  if (note.tags.some(([name]) => name === 'content-warning')) {
    return { title, description: 'This post has a content warning.', type: 'article', complete: !!author };
  }
  const photo = note.content.match(/https:\/\/\S+\.(?:png|jpe?g|gif|webp)(?:\?\S*)?(?=\s|$)/i)?.[0];
  return {
    title,
    description: shorten(toPlainText(note.content), MAX_DESCRIPTION) || (photo ? 'Shared a picture' : undefined),
    ...(isPicture(photo) ? { image: photo } : isPicture(author?.picture) && { image: author.picture, isSmall: true }),
    type: 'article',
    complete: !!author
  };
}

async function describeProfile(pubkey) {
  const profile = await findProfile(pubkey);
  if (!profile) return { title: 'A profile on Nostr', complete: false };
  return {
    title: profile.name ? `${shorten(profile.name, MAX_TITLE)} on Nostr` : 'A profile on Nostr',
    description: shorten(profile.about, MAX_DESCRIPTION) || undefined,
    ...(isPicture(profile.picture) && { image: profile.picture, isSmall: true }),
    type: 'profile'
  };
}

async function describe(path) {
  let parts;
  try {
    parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return {};
  }
  const [page, value = ''] = parts;
  if (page === 'note') {
    const id = toHexId(value, ['note', 'nevent']);
    return id ? describeNote(id) : {};
  }
  if (page === 'profile') {
    const pubkey = toHexId(value, ['npub', 'nprofile']);
    return pubkey ? describeProfile(pubkey) : {};
  }
  // Only what can be a hashtag, or links could be made to say anything
  if (page === 'topic' && /^[\p{L}\p{M}\p{N}_]{1,50}$/u.test(value)) {
    return { title: `#${value} on Nostr`, description: `See what people are posting about #${value} on Nostr, the open social network. No account needed.` };
  }
  if (page === 'firehose') {
    return { title: 'The Nostr firehose, live', description: 'Watch posts from across Nostr stream in as they\'re published. No ranking, no account needed.' };
  }
  return {};
}

/** The page a crawler gets. `complete` is false when something couldn't be found this time. */
export async function renderPreview(path, site) {
  let page = {};
  try {
    page = await describe(path);
  } catch (error) {
    console.error('Could not describe', path, error);
    page = { complete: false };
  }
  const {
    title = 'Ghostcopywrite', description = 'Explore Nostr, the open social network. No account needed.',
    image = `${site}/preview.png`, isSmall = false, type = 'website', complete = true
  } = page;
  const tags = [
    ['property', 'og:site_name', 'Ghostcopywrite'],
    ['property', 'og:title', title],
    ['property', 'og:description', description],
    ['property', 'og:image', image],
    ['property', 'og:url', site + path],
    ['property', 'og:type', type],
    ['name', 'description', description],
    ['name', 'twitter:card', isSmall ? 'summary' : 'summary_large_image'],
    ['name', 'twitter:title', title],
    ['name', 'twitter:description', description],
    ['name', 'twitter:image', image]
  ].map(([kind, name, content]) => `<meta ${kind}="${name}" content="${escapeHtml(content)}">`);
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
${tags.join('\n')}
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(description)}</p>
</body>
</html>`;
  return { html, complete };
}
