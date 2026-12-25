import { Component, PropsWithChildren } from 'react';
import { useLocation } from 'react-router-dom';
import { EmptyState } from './ui';

class Boundary extends Component<PropsWithChildren, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page">
        <EmptyState title="Something went wrong on this page">
          <p className="mb-4 break-words">{this.state.error.message}</p>
          <button type="button" className="btn-primary text-sm" onClick={() => window.location.reload()}>Reload</button>
        </EmptyState>
      </div>
    );
  }
}

/** Says so when a page breaks, rather than leaving the screen blank. Other pages still work. */
export default function PageErrors({ children }: PropsWithChildren) {
  const { pathname } = useLocation();
  return <Boundary key={pathname.split('/')[1]}>{children}</Boundary>;
}
