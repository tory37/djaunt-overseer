// Pure: animations added to the Office's portrait SVG. A spinner in the top-left corner while background work runs,
// opposite the state dot in the bottom-right, the whole guy pulsing with that dot while he works, and the whole portrait
// in gray while he's suspended. An SVG whose
// shape isn't the expected one comes back unchanged.

const SVG_OPEN_TAG = /<svg\b[^>]*>/;
const VIEW_BOX = /\bviewBox="([^"]*)"/;
const SVG_CLOSE_TAG = "</svg>";
const OPACITY_ANIMATION = /<animate\b[^>]*\battributeName="opacity"[^>]*\/>/;
const GROUP_OPEN_TAG = /<g\b[^>]*>/;
const GRAYSCALE_FILTER_ID = "overseer-grayscale";

// The portrait is 16 units across; these are in those units and scale with the viewBox.
const PORTRAIT_UNITS = 16;
const SPINNER_CENTER = 3.5;
const SPINNER_RADIUS = 2.5;
const SPINNER_STROKE = 1.5;
const SPINNER_OUTLINE_STROKE = 2.5;
const SPINNER_SECONDS_PER_TURN = 1;
// The Office draws its outlines and the dot's ring in this color.
const OUTLINE_COLOR = "#14141C";
const DECIMAL_PLACES = 3;

interface ViewBox {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

// A three-quarter arc that turns once a second, ringed in the outline color so it reads on any background.
export function withSpinner(svg: string, color: string): string {
  const viewBox = parseViewBox(svg);
  const closeIndex = svg.lastIndexOf(SVG_CLOSE_TAG);
  if (viewBox === undefined || closeIndex < 0) {
    return svg;
  }
  const unit = Math.min(viewBox.width, viewBox.height) / PORTRAIT_UNITS;
  const centerX = round(viewBox.minX + SPINNER_CENTER * unit);
  const centerY = round(viewBox.minY + SPINNER_CENTER * unit);
  const radius = round(SPINNER_RADIUS * unit);
  // From the top, clockwise around to the left: three quarters of the circle.
  const arcPath = `M${centerX} ${round(centerY - radius)}A${radius} ${radius} 0 1 1 ${round(centerX - radius)} ${centerY}`;
  const arc = (stroke: string, width: number) =>
    `<path d="${arcPath}" fill="none" stroke="${stroke}" stroke-width="${round(width * unit)}" stroke-linecap="round"/>`;
  const rotation = `<animateTransform attributeName="transform" type="rotate" from="0 ${centerX} ${centerY}" ` +
    `to="360 ${centerX} ${centerY}" dur="${SPINNER_SECONDS_PER_TURN}s" repeatCount="indefinite"/>`;
  const spinner = `<g shape-rendering="geometricPrecision">` +
    `${arc(OUTLINE_COLOR, SPINNER_OUTLINE_STROKE)}${arc(color, SPINNER_STROKE)}${rotation}</g>`;
  return svg.slice(0, closeIndex) + spinner + svg.slice(closeIndex);
}

// Copies the state dot's opacity pulse onto the guy's group, so both start at load and beat together.
export function withBodyPulse(svg: string): string {
  const pulse = OPACITY_ANIMATION.exec(svg)?.[0];
  const svgOpen = SVG_OPEN_TAG.exec(svg);
  if (pulse === undefined || svgOpen === null) {
    return svg;
  }
  const bodyStart = svgOpen.index + svgOpen[0].length;
  const bodyOpen = GROUP_OPEN_TAG.exec(svg.slice(bodyStart));
  if (bodyOpen === null || bodyOpen[0].endsWith("/>")) {
    return svg;
  }
  const insertAt = bodyStart + bodyOpen.index + bodyOpen[0].length;
  return svg.slice(0, insertAt) + pulse + svg.slice(insertAt);
}

// Wraps everything, the state dot included, in a filter that drops all color.
export function withGrayscale(svg: string): string {
  const svgOpen = SVG_OPEN_TAG.exec(svg);
  const closeIndex = svg.lastIndexOf(SVG_CLOSE_TAG);
  if (svgOpen === null || svgOpen[0].endsWith("/>") || closeIndex < 0) {
    return svg;
  }
  const bodyStart = svgOpen.index + svgOpen[0].length;
  const grayGroupOpen = `<defs><filter id="${GRAYSCALE_FILTER_ID}"><feColorMatrix type="saturate" values="0"/></filter></defs>` +
    `<g filter="url(#${GRAYSCALE_FILTER_ID})">`;
  return svg.slice(0, bodyStart) + grayGroupOpen + svg.slice(bodyStart, closeIndex) + "</g>" + svg.slice(closeIndex);
}

function parseViewBox(svg: string): ViewBox | undefined {
  const svgOpen = SVG_OPEN_TAG.exec(svg)?.[0];
  const values = svgOpen === undefined ? undefined : VIEW_BOX.exec(svgOpen)?.[1].trim().split(/[\s,]+/).map(Number);
  if (values === undefined || values.length !== 4 || values.some((value) => !Number.isFinite(value))) {
    return undefined;
  }
  const [minX, minY, width, height] = values;
  return width > 0 && height > 0 ? { minX, minY, width, height } : undefined;
}

function round(value: number): number {
  return Number(value.toFixed(DECIMAL_PLACES));
}
