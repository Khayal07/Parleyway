import { createElement, useEffect, useRef, type HTMLAttributes, type Ref } from "react";
import { pressable, refract } from "../lib/glass";

interface Props extends HTMLAttributes<HTMLElement> {
  as?: "div" | "section" | "nav" | "button" | "form";
  /** A panel with text in it instead of a small clear control. */
  read?: boolean;
  /** Only for buttons. */
  type?: "button" | "submit";
  disabled?: boolean;
  /** A big panel on a phone: blur only, bending its edge costs too much there. */
  plain?: boolean;
  boxRef?: Ref<HTMLElement>;
}

/** A floating piece of glass. Never put one inside another. */
export default function Glass({ as = "div", read, plain, boxRef, className = "", ...rest }: Props) {
  const own = useRef<HTMLElement>(null);
  const press = as === "button";

  useEffect(() => {
    const node = own.current!;
    const clean = [
      plain ? undefined : refract(node, read ? 80 : 56, read ? 32 : 26),
      press ? pressable(node) : undefined,
    ];
    return () => clean.forEach((stop) => stop?.());
  }, [plain, press, read]);

  return createElement(as, {
    ...(press && { type: "button" }),
    ...rest,
    ref: (node: HTMLElement | null) => {
      own.current = node;
      if (typeof boxRef === "function") boxRef(node);
      else if (boxRef) boxRef.current = node;
    },
    className: `glass ${read ? "glass--read" : ""} ${press ? "glass--press" : ""} ${className}`,
  });
}
