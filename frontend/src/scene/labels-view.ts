/** The labels on the columns: small buttons over the map. */
import { placeLabels, type LabelWish, type Post, type Rect } from "./labels";

export interface Label {
  id: string;
  look: "normal" | "chosen" | "refused";
  name: string;
  strong: string;
  rest: string;
  x: number;
  y: number;
  foot: number;
  rank: number;
}

interface Shown {
  el: HTMLButtonElement;
  strong: HTMLElement;
  rest: HTMLElement;
  text: string;
  width: number;
}

const HEIGHT = 24;

export class LabelView {
  private shown = new Map<string, Shown>();
  private boxes: Rect[] = [];
  private boxesAt = -Infinity;

  constructor(
    private root: HTMLElement,
    private pick: (id: string) => void,
    private avoid: () => Rect[],
  ) {
    // The letters change their width when the font arrives
    void document.fonts?.ready.then(() => {
      for (const s of this.shown.values()) s.width = 0;
    });
  }

  private make(id: string): Shown {
    const el = document.createElement("button");
    el.type = "button";
    el.tabIndex = -1; // the list beside the map has the same stops for the keyboard
    el.hidden = true;
    const strong = el.appendChild(document.createElement("strong"));
    const rest = el.appendChild(document.createElement("span"));
    el.addEventListener("click", () => this.pick(id));
    this.root.append(el);
    const s = { el, strong, rest, text: "", width: 0 };
    this.shown.set(id, s);
    return s;
  }

  /** Looks where the panels are, at most twice a second. True when one of them has moved. */
  look(): boolean {
    const now = performance.now();
    if (now - this.boxesAt < 490) return false;
    this.boxesAt = now;
    const own = this.root.getBoundingClientRect();
    const boxes = this.avoid().map((r) => ({
      left: r.left - own.left, right: r.right - own.left, top: r.top - own.top, bottom: r.bottom - own.top,
    }));
    const moved = JSON.stringify(boxes) !== JSON.stringify(this.boxes);
    this.boxes = boxes;
    return moved;
  }

  update(labels: Label[], posts: Post[], width: number, height: number) {
    this.look();
    const wishes: LabelWish[] = labels.map((l) => {
      const s = this.shown.get(l.id) ?? this.make(l.id);
      const text = `${l.look}|${l.strong}|${l.rest}|${l.name}`;
      if (s.text !== text) {
        s.text = text;
        s.width = 0;
        s.el.className = `scene-label scene-label--${l.look}`;
        s.el.setAttribute("aria-label", l.name);
        s.strong.textContent = l.strong;
        s.rest.textContent = l.rest ? ` ${l.rest}` : "";
      }
      if (!s.width) {
        s.el.hidden = false;
        s.width = Math.ceil(s.el.getBoundingClientRect().width);
      }
      return { id: l.id, x: l.x, y: l.y, foot: l.foot, rank: l.rank, width: s.width, height: HEIGHT };
    });
    const placed = placeLabels(wishes, posts, this.boxes, width, height);
    for (const [id, s] of this.shown) {
      const r = placed.get(id);
      if (s.el.hidden !== !r) s.el.hidden = !r;
      if (r) s.el.style.transform = `translate(${Math.round(r.left)}px, ${Math.round(r.top)}px)`;
    }
    for (const [id, s] of this.shown)
      if (!labels.some((l) => l.id === id)) {
        s.el.remove();
        this.shown.delete(id);
      }
  }

  /** The panels have moved. */
  forget() {
    this.boxesAt = -Infinity;
  }
}
