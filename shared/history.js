/** Snapshot history with transaction coalescing for continuous controls. */
export class History {
  constructor(initialState, options = {}) {
    this.limit = Math.max(2, options.limit ?? 80);
    this.undoStack = [];
    this.redoStack = [];
    this.present = initialState;
    this.lastKey = null;
    this.lastAt = 0;
    this.coalesceMs = options.coalesceMs ?? 1400;
    this.onChange = options.onChange ?? null;
    this.equal = options.equal ?? ((a, b) => JSON.stringify(a) === JSON.stringify(b));
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  _notify() {
    if (this.onChange) this.onChange(this);
  }

  /**
   * Commit a new state. Repeated commits with the same coalesceKey inside the
   * window replace the last snapshot, so a dragged slider is one undo step.
   */
  commit(nextState, options = {}) {
    const { coalesceKey = null, now = Date.now(), keepRedo = false } = options;
    if (this.equal(this.present, nextState)) return false;
    const coalesce = Boolean(coalesceKey) && coalesceKey === this.lastKey && now - this.lastAt <= this.coalesceMs && this.undoStack.length > 0;
    if (!coalesce) {
      this.undoStack.push(this.present);
      if (this.undoStack.length > this.limit) this.undoStack.shift();
    }
    this.present = nextState;
    if (!keepRedo) this.redoStack = [];
    this.lastKey = coalesceKey;
    this.lastAt = now;
    this._notify();
    return true;
  }

  /** Replace the present without creating an undo step (for external synchronization). */
  replacePresent(nextState) {
    this.present = nextState;
    this.lastKey = null;
    this._notify();
  }

  undo() {
    if (!this.canUndo) return null;
    this.redoStack.push(this.present);
    this.present = this.undoStack.pop();
    this.lastKey = null;
    this._notify();
    return this.present;
  }

  redo() {
    if (!this.canRedo) return null;
    this.undoStack.push(this.present);
    this.present = this.redoStack.pop();
    this.lastKey = null;
    this._notify();
    return this.present;
  }

  reset(initialState) {
    this.undoStack = [];
    this.redoStack = [];
    this.present = initialState;
    this.lastKey = null;
    this.lastAt = 0;
    this._notify();
  }

  /** End a coalescing gesture so the next change starts a new undo step. */
  seal() {
    this.lastKey = null;
  }
}
