// One extension UI per tab at a time: an area selection, a recording or the save panel.

export type SessionState = 'idle' | 'selecting' | 'recording' | 'panel';

export class TabSession {
  state: SessionState = 'idle';
  private refocus: (() => void) | undefined;
  private isAlive: (() => boolean) | undefined;

  /**
   * Moves into `next` and remembers how to bring that UI back to the front. Returns false, and refocuses the UI
   * already showing, when the tab isn't idle, so a second trigger never stacks overlays or starts two recorders.
   * The one exception: a UI marked `shown` that has since gone (the page removed it) frees the tab.
   */
  begin(next: Exclude<SessionState, 'idle'>, refocus?: () => void): boolean {
    if (this.state !== 'idle' && this.isAlive && !this.isAlive()) this.end();
    if (this.state !== 'idle') {
      this.refocus?.();
      return false;
    }
    this.state = next;
    this.refocus = refocus;
    return true;
  }

  /**
   * Marks the UI that began as on screen. Until then (while it is still opening) the tab stays held whatever
   * happens; from then on `isAlive` returning false lets the next `begin` through.
   */
  shown(isAlive: () => boolean): void {
    if (this.state !== 'idle') this.isAlive = isAlive;
  }

  /** Back to idle, once the UI that began has gone. */
  end(): void {
    this.state = 'idle';
    this.refocus = undefined;
    this.isAlive = undefined;
  }
}
