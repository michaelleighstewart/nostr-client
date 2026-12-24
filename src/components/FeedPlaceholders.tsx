/** Stand-ins for notes while they load. */
export default function FeedPlaceholders() {
  return (
    <div className="space-y-3 pt-4" role="status" aria-label="Loading">
      {[1, 2, 3, 4].map(i => (
        <div key={i} className="card p-4 animate-pulse">
          <div className="flex items-center gap-3 mb-3">
            <div className="w-10 h-10 rounded-full bg-gray-700" />
            <div className="space-y-2 flex-1">
              <div className="h-3 bg-gray-700 rounded w-24" />
              <div className="h-2 bg-gray-700 rounded w-16" />
            </div>
          </div>
          <div className="space-y-2">
            <div className="h-3 bg-gray-700 rounded w-full" />
            <div className="h-3 bg-gray-700 rounded w-3/4" />
          </div>
        </div>
      ))}
    </div>
  );
}
