/**
 * Fetches media from the page's context, with its cookies, so images behind a sign-in still come through.
 * Returns null on any failure (CORS, network, an error status); the panel then tries under the extension.
 */
export async function fetchMedia(url: string): Promise<Blob | null> {
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) return null;
    return await res.blob();
  } catch {
    return null;
  }
}
