// The backend (nostr-client-api) is optional. Set VITE_API_URL at build time to
// turn on the features that need it: AI replies, podcasts and server-side graph sync.
const API_URL: string = import.meta.env.VITE_API_URL ?? '';

export const HAS_API = API_URL !== '';

export const API_URLS = {
  API_URL,
  FILE_UPLOAD: 'https://z2wavnt1bj.execute-api.us-west-2.amazonaws.com/prod/upload'
};

/** Best-effort background job. Must never affect what the user is doing. */
export function queueBatchJob(type: string, params: Record<string, unknown>): void {
  if (!HAS_API) return;
  fetch(`${API_URL}batch-processor`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type, params }),
  }).catch(error => console.warn('Error calling batch-processor:', error));
}
