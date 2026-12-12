// Runs in Slack's page before its huddle client loads. Keep this function self-contained.
export function installSlackScreenShare() {
  const devices = navigator.mediaDevices;
  if (!devices?.getDisplayMedia) return;
  const capture = devices.getDisplayMedia.bind(devices);
  devices.getDisplayMedia = async (options) => {
    const stream = await capture(options);
    const [video] = stream.getVideoTracks();
    if (!video) return stream;
    const apply = video.applyConstraints.bind(video);
    video.applyConstraints = (constraints) => {
      if (video.readyState !== "live") return apply(constraints);
      // Electron reopens the macOS picker on every source restart. A second track makes
      // Chromium adapt the existing source in place. It queues stop after applyConstraints.
      const temporary = video.clone();
      try {
        temporary.enabled = false;
        return apply(constraints);
      } finally {
        temporary.stop();
      }
    };
    return stream;
  };
}
