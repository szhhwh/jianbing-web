import { CanvasTextMetrics, Container, Graphics, Text, TextStyle } from "pixi.js";
import { roundRect } from "./shapes";
import { LABEL_FONT_FAMILY, LABEL_FONT_SIZE } from "./style";

const MAX_LABELS = 64;

interface Label {
  root: Container;
  back: Graphics;
  text: Text;
  width: number;
  resolution: number;
  usedAt: number;
}

const style = new TextStyle({ fontFamily: LABEL_FONT_FAMILY, fontSize: LABEL_FONT_SIZE, fill: "#ffffff" });

/** Author name tags: white text on a rounded tag in the author's color. */
export class Labels {
  private labels = new Map<string, Label>();
  private frame = 0;

  /** A tag whose top-left corner of the text area is at (x, y - 18), as in the original layout. */
  get(text: string, color: string, resolution: number): Container {
    const key = `${color}\n${text}`;
    let label = this.labels.get(key);
    if (!label) {
      const root = new Container();
      const back = new Graphics();
      const node = new Text({ text, style, anchor: { x: 0, y: 0.5 } });
      root.addChild(back, node);
      label = { root, back, text: node, width: -1, resolution: 0, usedAt: 0 };
      this.labels.set(key, label);
    }
    label.usedAt = this.frame;
    if (label.resolution !== resolution) {
      label.resolution = resolution;
      label.text.resolution = resolution;
    }
    const width = CanvasTextMetrics.measureText(text, style).width + 12;
    if (width !== label.width) {
      label.width = width;
      label.back.clear();
      roundRect(label.back, 0, -18, width, 20, 7);
      label.back.fill(color);
      label.text.position.set(6, -8);
    }
    return label.root;
  }

  endFrame() {
    const frame = this.frame++;
    if (this.labels.size <= MAX_LABELS) return;
    for (const [key, label] of this.labels) {
      if (label.usedAt === frame) continue;
      label.root.destroy({ children: true });
      this.labels.delete(key);
      if (this.labels.size <= MAX_LABELS) break;
    }
  }

  /** Font loading can change the measured width and the rasterized text. */
  clear() {
    for (const label of this.labels.values()) label.root.destroy({ children: true });
    this.labels.clear();
  }

  destroy() {
    this.clear();
  }
}
