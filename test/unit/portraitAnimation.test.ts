import { describe, expect, it } from "vitest";
import { withBodyPulse, withGrayscale, withSpinner } from "../../src/portraitAnimation";

const PULSE = `<animate attributeName="opacity" values="1;0.35;1" dur="1.2s" repeatCount="indefinite"/>`;
const BODY = `<g><rect x="5" y="3" width="6" height="1" fill="#F2C9A0"/></g>`;
const BADGE = `<circle cx="12.5" cy="12.5" r="3" fill="#14141C"/><circle cx="12.5" cy="12.5" r="2" fill="#0DBC79">${PULSE}</circle>`;

function portrait(viewBox = "0 0 16 16", badge = BADGE): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="${viewBox}" shape-rendering="crispEdges">` +
    `${BODY}${badge}</svg>`;
}

describe("withSpinner", () => {
  it("adds a rotating three-quarter arc in the top-left corner, last, in the given color", () => {
    const svg = withSpinner(portrait(), "#47D9A4");
    expect(svg.startsWith(portrait().slice(0, -"</svg>".length))).toBe(true);
    expect(svg.endsWith("</g></svg>")).toBe(true);
    expect(svg).toContain(`d="M3.5 1A2.5 2.5 0 1 1 1 3.5"`);
    expect(svg).toContain(`stroke="#47D9A4" stroke-width="1.5"`);
    expect(svg).toContain(`stroke="#14141C" stroke-width="2.5"`);
    expect(svg).toContain(
      `<animateTransform attributeName="transform" type="rotate" from="0 3.5 3.5" to="360 3.5 3.5" dur="1s" repeatCount="indefinite"/>`,
    );
  });

  it("scales and offsets with the viewBox", () => {
    const svg = withSpinner(portrait("8 8 32 32"), "#47D9A4");
    expect(svg).toContain(`d="M15 10A5 5 0 1 1 10 15"`);
    expect(svg).toContain(`from="0 15 15"`);
  });

  it("returns the input unchanged without a usable viewBox or closing tag", () => {
    for (const svg of [portrait("0 0 16"), portrait("0 0 a 16"), portrait("0 0 0 16"), "<svg viewBox=\"0 0 16 16\">", "not svg"]) {
      expect(withSpinner(svg, "#47D9A4")).toBe(svg);
    }
  });
});

describe("withBodyPulse", () => {
  it("copies the dot's pulse to the start of the guy's group", () => {
    expect(withBodyPulse(portrait())).toBe(portrait().replace("<g>", `<g>${PULSE}`));
  });

  it("returns the input unchanged when the dot doesn't pulse or there is no group", () => {
    const still = portrait("0 0 16 16", `<circle cx="12.5" cy="12.5" r="2" fill="#0DBC79"/>`);
    expect(withBodyPulse(still)).toBe(still);
    const noGroup = `<svg viewBox="0 0 16 16">${BADGE}</svg>`;
    expect(withBodyPulse(noGroup)).toBe(noGroup);
  });
});

describe("withGrayscale", () => {
  it("wraps the guy and the dot in a saturate-0 filter", () => {
    const svg = withGrayscale(portrait());
    expect(svg).toContain(`<feColorMatrix type="saturate" values="0"/>`);
    expect(svg).toContain(`<g filter="url(#overseer-grayscale)">${BODY}${BADGE}</g></svg>`);
  });

  it("returns the input unchanged when it isn't an SVG with a body", () => {
    expect(withGrayscale("<g/>")).toBe("<g/>");
    expect(withGrayscale("<svg/>")).toBe("<svg/>");
  });
});
