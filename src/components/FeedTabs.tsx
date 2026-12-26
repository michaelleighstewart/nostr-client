import { NavLink } from 'react-router-dom';

/** For switching between the chosen people's notes and everybody's. */
export default function FeedTabs() {
  const style = ({ isActive }: { isActive: boolean }) => `tab hover:text-white ${isActive ? 'tab-active' : ''}`;
  return (
    <nav aria-label="Feeds" className="flex gap-2 mb-4">
      <NavLink to="/" end className={style}>Popular</NavLink>
      <NavLink to="/firehose" className={style}>Firehose</NavLink>
    </nav>
  );
}
