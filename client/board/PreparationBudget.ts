// Reserve time for input, submission and compositing on every refresh. Work and
// byte limits also bound the deferred Pixi/GPU work which the clock cannot see.
const MAX_WORK = 128;
export const MAX_UPLOAD_BYTES = 768 * 1024;

export class PreparationBudget {
  private readonly start = performance.now();
  private work = 0;
  private bytes = 0;

  constructor(private readonly moving: boolean) {}

  take(work: number, bytes = 0) {
    // A single slot or geometry block must always be able to make progress.
    const time = this.moving ? 2.5 : 5;
    if (this.work && (this.work + work > MAX_WORK || this.bytes + bytes > MAX_UPLOAD_BYTES ||
        performance.now() - this.start >= time)) return false;
    this.work += work;
    this.bytes += bytes;
    return true;
  }
}
