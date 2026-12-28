import { renderPreview } from './preview.mjs';

const SITE = process.env.SITE_URL ?? 'https://ghostcopywrite.com';

/** Answers link-preview crawlers, which don't run the app. CloudFront puts /_preview in front of the path they asked for. */
export const handler = async event => {
  const path = (event.rawPath ?? '/').replace(/^\/_preview/, '') || '/';
  const { html, complete } = await renderPreview(path, SITE);
  return {
    statusCode: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // One that's missing something may do better next time
      'cache-control': `public, max-age=${complete ? 3600 : 30}`
    },
    body: html
  };
};
