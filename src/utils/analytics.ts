import { WALLET_PREFIX } from './wallet';

/**
 * Google Analytics can read everything on a page, including a stored private key or wallet connection. So it
 * only runs for people with neither, and never on the page where those are made, shown and typed in.
 */
const MEASUREMENT_ID = 'G-1H7T7K7T62';
export const KEYS_PATH = '/generate-key';

let running = false;

export const isAnalyticsRunning = (): boolean => running;

const hasSecrets = () => !!localStorage.getItem('privateKey') || Object.keys(localStorage).some(key => key.startsWith(WALLET_PREFIX));

export function startAnalytics(pathname: string): void {
  if (running || !import.meta.env.PROD || pathname.startsWith(KEYS_PATH) || hasSecrets()) return;
  running = true;
  const dataLayer: unknown[] = (window as any).dataLayer ??= [];
  // Google's script only understands the arguments object itself, not an array
  function gtag(..._args: unknown[]) {
    dataLayer.push(arguments); // eslint-disable-line prefer-rest-params
  }
  gtag('js', new Date());
  gtag('config', MEASUREMENT_ID);
  const script = document.createElement('script');
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`;
  document.head.append(script);
}
