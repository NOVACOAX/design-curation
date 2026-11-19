// One extension UI per tab at a time: an area selection, a recording or the save panel.

export type SessionState = 'idle' | 'selecting' | 'recording' | 'panel';

export class TabSession {
  state: SessionState = 'idle';
  private refocus: (() => void) | undefined;

  /**
   * Moves into `next` and remembers how to bring that UI back to the front. Returns false, and refocuses the UI
   * already showing, when the tab isn't idle, so a second trigger never stacks overlays or starts two recorders.
   */
  begin(next: Exclude<SessionState, 'idle'>, refocus?: () => void): boolean {
    if (this.state !== 'idle') {
      this.refocus?.();
      return false;
    }
    this.state = next;
    this.refocus = refocus;
    return true;
  }

  /** Back to idle, once the UI that began has gone. */
  end(): void {
    this.state = 'idle';
    this.refocus = undefined;
  }
}
