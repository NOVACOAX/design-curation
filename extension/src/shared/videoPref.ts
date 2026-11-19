// Per-site memory of how a right-clicked video was saved on a site the server knows (ruling R4).
export type VideoSitePref = 'link' | 'file';

async function allPrefs(): Promise<Record<string, VideoSitePref>> {
  const { videoSitePref } = await chrome.storage.local.get(['videoSitePref']);
  return videoSitePref && typeof videoSitePref === 'object' ? (videoSitePref as Record<string, VideoSitePref>) : {};
}

/** The choice last saved with on this host, if any. */
export async function getVideoSitePref(host: string): Promise<VideoSitePref | undefined> {
  return (await allPrefs())[host];
}

/** Remembers the choice for this host, keeping the others. */
export async function rememberVideoSitePref(host: string, pref: VideoSitePref): Promise<void> {
  await chrome.storage.local.set({ videoSitePref: { ...(await allPrefs()), [host]: pref } });
}
