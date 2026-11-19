/** A box in CSS px, relative to the viewport. */
export type Rect = { x: number; y: number; width: number; height: number };

/** The viewport's size in CSS px (`innerWidth` × `innerHeight`). */
export type Viewport = { width: number; height: number };

/** Clips a box to [0, w] × [0, h]; the width and height shrink with it and never go negative. */
function clip(r: Rect, w: number, h: number): Rect {
  const x0 = Math.min(Math.max(r.x, 0), w);
  const y0 = Math.min(Math.max(r.y, 0), h);
  const x1 = Math.min(Math.max(r.x + r.width, 0), w);
  const y1 = Math.min(Math.max(r.y + r.height, 0), h);
  return { x: x0, y: y0, width: Math.max(x1 - x0, 0), height: Math.max(y1 - y0, 0) };
}

/** Keeps a dragged box inside the viewport. */
export function clampToViewport(r: Rect, vw: number, vh: number): Rect {
  return clip(r, vw, vh);
}

/**
 * Turns a box in CSS px into device px for cropping a captured image. `scale` is the capture's pixels per CSS px:
 * the captured width over the viewport's width, which includes page zoom (125% zoom on a 2x screen is 2.5). Each
 * edge is rounded, not the size, so the crop covers the box edge to edge and neighbouring boxes share an edge.
 */
export function cropRect(r: Rect, scale: number, imageWidth: number, imageHeight: number): Rect {
  const x0 = Math.round(r.x * scale);
  const y0 = Math.round(r.y * scale);
  const x1 = Math.round((r.x + r.width) * scale);
  const y1 = Math.round((r.y + r.height) * scale);
  return clip({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, imageWidth, imageHeight);
}
