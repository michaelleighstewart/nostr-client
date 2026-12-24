import React from 'react';

interface VideoEmbedProps {
  url: string;
}

const VideoEmbed: React.FC<VideoEmbedProps> = ({ url }) => {
  return (
    <div className="video-embed">
      <video
        controls
        preload="metadata"
        playsInline
        width="100%"
        height="auto"
        className="rounded-xl mt-2 max-h-[32rem] bg-black"
      >
        <source src={url} type="video/mp4" />
        <source src={url} type="video/avi" />
        <source src={url} type="video/quicktime" />
        Your browser does not support the video tag.
      </video>
    </div>
  );
};

export default VideoEmbed;
