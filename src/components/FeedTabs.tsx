import { NavLink } from 'react-router-dom';
import { useViewer } from '../utils/noteStats';

/** For switching between the chosen people's notes and everybody's. */
export default function FeedTabs() {
  const viewer = useViewer();
  const style = ({ isActive }: { isActive: boolean }) => `tab hover:text-white ${isActive ? 'tab-active' : ''}`;
  return (
    <nav aria-label="Feeds" className="flex gap-2 mb-4">
      <NavLink to="/" end className={style}>{viewer ? 'Your feed' : 'Popular'}</NavLink>
      <NavLink to="/firehose" className={style}>Firehose</NavLink>
    </nav>
  );
}
