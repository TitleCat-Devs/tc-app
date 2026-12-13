import { ADD_TO_THREAD_PATH } from "@t3tools/shared/panther/addToThread";
const SVG_NS = "http://www.w3.org/2000/svg";
export function createSvgIcon(
  paths: ReadonlyArray<string>,
  size: number,
  strokeWidth = 1.9,
): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", String(strokeWidth));
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

export function addToThreadIcon(size: number) {
  return createSvgIcon([ADD_TO_THREAD_PATH], size, 2);
}
