import { ArrowLeftIcon } from '@heroicons/react/24/outline';
import { ReactNode, useEffect, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { useNavigate } from 'react-router-dom';

const SIZES = { xs: 'w-5 h-5 text-[10px]', sm: 'w-8 h-8 text-xs', md: 'w-10 h-10 text-sm', lg: 'w-12 h-12 text-base', xl: 'w-24 h-24 text-3xl' };

/** Someone's picture, or their initial if they have none or it won't load. */
export function Avatar({ src, name, size = 'md' }: { src?: string; name?: string; size?: keyof typeof SIZES }) {
  const [failed, setFailed] = useState<string>();
  return src && src !== failed ? (
    <img
      src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(src)}
      className={`${SIZES[size]} rounded-full object-cover ring-1 ring-white/10 flex-shrink-0 bg-white/5`}
    />
  ) : (
    <span className={`${SIZES[size]} rounded-full bg-violet-600/20 text-violet-400 font-bold flex items-center justify-center flex-shrink-0`}>
      {[...(name || '?')][0].toUpperCase()}
    </span>
  );
}

/** Names the browser tab. */
export const PageTitle = ({ title }: { title: string }) => <Helmet><title>{`${title} | Ghostcopywrite`}</title></Helmet>;

/** The heading of a page, which also names the browser tab. */
export function PageHeader({ title, back, children }: { title: string; back?: boolean; children?: ReactNode }) {
  const navigate = useNavigate();
  return (
    <header className="flex items-center gap-3 mb-4 min-h-10">
      <PageTitle title={title} />
      {back && (
        <button type="button" onClick={() => navigate(-1)} aria-label="Back" className="btn-ghost p-2 -ml-2">
          <ArrowLeftIcon className="h-5 w-5" />
        </button>
      )}
      <h1 className="text-xl font-bold text-white flex-1 truncate">{title}</h1>
      {children}
    </header>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="card p-8 text-center">
      <p className="text-sm font-semibold text-white mb-1">{title}</p>
      {children && <div className="text-sm text-gray-400">{children}</div>}
    </div>
  );
}

/** Stand-ins for rows of people or alerts while they load. */
export function RowPlaceholders({ rows = 6 }: { rows?: number }) {
  return (
    <div className="card divide-y divide-white/5" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 p-4 animate-pulse">
          <div className="w-10 h-10 rounded-full bg-gray-700" />
          <div className="space-y-2 flex-1">
            <div className="h-3 bg-gray-700 rounded w-32" />
            <div className="h-2 bg-gray-700 rounded w-2/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);
  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className="card p-6 w-full max-w-md shadow-2xl" onClick={event => event.stopPropagation()}>
        <h2 className="text-lg font-bold text-white mb-3">{title}</h2>
        {children}
      </div>
    </div>
  );
}
