/** Everything on the page that a label on the map must not cover. */
export const avoidBoxes = (): DOMRect[] =>
  [...document.querySelectorAll("[data-avoid]")].map((el) => el.getBoundingClientRect());
