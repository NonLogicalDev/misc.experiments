// Input updates this independently of React so the next render can use the
// newest selected pose. Keyboard and assistive changes request one frame too.
export function createTrackScrub(invalidate) {
  return {
    active: false,
    index: null,
    pending: false,
    begin(index) {
      this.active = true;
      this.update(index);
    },
    update(index) {
      if (!Number.isInteger(index) || index < 0) return;
      this.index = index;
      this.pending = true;
      invalidate();
    },
    take() {
      if (!this.pending) return null;
      this.pending = false;
      return this.index;
    },
    end() {
      const pending = this.pending;
      this.active = false;
      if (pending) invalidate();
    },
    reset() {
      this.active = false;
      this.index = null;
      this.pending = false;
    },
  };
}
