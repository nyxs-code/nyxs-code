// What a world still waits for. In a render every piece that loads (a texture, a model, a font) used to draw the
// whole world when it arrived: a street with a shop window full of bread was drawn some sixty times before its
// first picture, a minute for each page. Now the world is drawn once, when the last piece is in place.

/** Something loading in a world: `release` lets the render go on. */
export type Load = { release: () => void };

export class LoadGate {
  private waiting = new Set<Load>();
  private arrived = new Set<Load>();
  private asked = false;

  /** `later` runs once React has mounted what the last piece brought: that may load something of its own. */
  constructor(
    private draw: () => void,
    private later: (run: () => void) => void = (run) => queueMicrotask(run),
  ) {}

  /** Whether a picture drawn now would lack something. */
  get loading() {
    return this.waiting.size > 0;
  }

  wait(load: Load) {
    this.arrived.delete(load);
    this.waiting.add(load);
  }

  /** It is in the scene: the render goes on after the picture that shows it. */
  arrive(load: Load) {
    this.waiting.delete(load);
    this.arrived.add(load);
    this.settle();
  }

  /** It left the scene, loaded or not: nobody waits for it, and the rest may have been waiting only for it. */
  leave(load: Load) {
    this.waiting.delete(load);
    this.arrived.delete(load);
    load.release();
    this.settle();
  }

  private settle() {
    if (this.asked) return;
    this.asked = true;
    this.later(() => {
      this.asked = false;
      if (this.waiting.size || !this.arrived.size) return;
      const ready = [...this.arrived];
      this.arrived.clear();
      this.draw();
      for (const load of ready) load.release();
    });
  }
}

const gates = new WeakMap<object, LoadGate>();

/** The gate of a world, by its scene. */
export function gateOf(scene: object, draw: () => void): LoadGate {
  let gate = gates.get(scene);
  if (!gate) gates.set(scene, (gate = new LoadGate(draw)));
  return gate;
}

/** Whether something of this world is still loading. */
export const isLoading = (scene: object) => gates.get(scene)?.loading ?? false;
