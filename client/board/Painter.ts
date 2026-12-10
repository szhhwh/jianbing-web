import { BlurFilter, Container, Graphics, Sprite, type Texture } from "pixi.js";
import { blurStrength } from "./style";

interface Blurred {
  g: Graphics;
  filter: BlurFilter;
}

/**
 * Immediate-mode drawing on a retained container. Each frame starts with begin() and
 * reuses the Graphics and Sprite objects of the previous frame in submission order.
 */
export class Painter {
  readonly root = new Container();
  private graphics: Graphics[] = [];
  private blurred: Blurred[] = [];
  private sprites: Sprite[] = [];
  private usedGraphics = 0;
  private usedBlurred = 0;
  private usedSprites = 0;
  private current: Graphics | null = null;

  begin() {
    this.root.removeChildren();
    this.usedGraphics = this.usedBlurred = this.usedSprites = 0;
    this.current = null;
  }

  /** Release geometry which the frame no longer draws. */
  end() {
    for (let i = this.usedGraphics; i < this.graphics.length; i++) this.graphics[i].clear();
    for (let i = this.usedBlurred; i < this.blurred.length; i++) this.blurred[i].g.clear();
  }

  /** The Graphics at the top of the stack, so consecutive shapes share one draw. */
  g(): Graphics {
    if (this.current) return this.current;
    let g = this.graphics[this.usedGraphics];
    if (!g) this.graphics.push((g = new Graphics()));
    this.usedGraphics++;
    g.clear();
    this.root.addChild(g);
    return (this.current = g);
  }

  /** A Graphics whose shapes are blurred like a Canvas shadow with the given shadowBlur. */
  shadow(shadowBlur: number): Graphics {
    let entry = this.blurred[this.usedBlurred];
    if (!entry) {
      const filter = new BlurFilter({ strength: 0, quality: 3, resolution: "inherit", antialias: "inherit" });
      const g = new Graphics();
      g.filters = [filter];
      this.blurred.push((entry = { g, filter }));
    }
    this.usedBlurred++;
    entry.filter.strength = blurStrength(shadowBlur);
    // Cover three standard deviations of the Canvas shadow.
    entry.filter.padding = Math.ceil(shadowBlur * 1.5) + 2;
    entry.g.clear();
    this.root.addChild(entry.g);
    this.current = null;
    return entry.g;
  }

  sprite(texture: Texture, x: number, y: number, scale: number, tint: string, alpha: number) {
    let sprite = this.sprites[this.usedSprites];
    if (!sprite) {
      sprite = new Sprite();
      sprite.anchor.set(0.5);
      this.sprites.push(sprite);
    }
    this.usedSprites++;
    sprite.texture = texture;
    sprite.position.set(x, y);
    sprite.scale.set(scale);
    sprite.tint = tint;
    sprite.alpha = alpha;
    this.root.addChild(sprite);
    this.current = null;
    return sprite;
  }

  /** Add an object which the caller owns, such as a cached label. */
  add(child: Container) {
    this.root.addChild(child);
    this.current = null;
  }

  destroy() {
    this.root.removeChildren();
    for (const g of this.graphics) g.destroy();
    for (const { g, filter } of this.blurred) {
      g.destroy();
      filter.destroy();
    }
    for (const sprite of this.sprites) sprite.destroy();
    this.root.destroy();
  }
}
