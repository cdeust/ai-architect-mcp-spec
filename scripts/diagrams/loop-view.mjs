/**
 * loop-view.mjs — docs/diagrams/spec-in-the-loop.svg, from
 * docs/diagrams/architect-os-loop.json alone: the six stations of architect-os's
 * loop, with architect-os's own names, then one lane per repository of the
 * system. Each sibling's lane puts one square per link under the station it
 * serves, in the status of the architect-os brick the link cites; this
 * repository's lane is the one washed in the accent. ai-architect-mcp-codebase
 * draws the same view from the same bytes, with its own lane washed.
 */

import { sha256 } from "./shared-data.mjs";
import { PAPER, esc, fit, lockup, measure, say, sheet, square, svgDocument, legendLine, wrap } from "./svg-kit.mjs";

export const SELF = "ai-architect-mcp-spec";
const KICKER = "AI-ARCHITECT-MCP-SPEC · THE ARCHITECT-OS LOOP";
const TITLE = "Where Spec sits in the loop";

// The geometry of this view, in SVG units. source: provisional layout, laid out
// to the width of architect-os's overview (1600) and checked on a Chrome
// rendering; any text that no longer fits its room is refused by fit() and wrap().
const WIDTH = 1600;
const LEFT = 64;
const PITCH = 248;
const STATION_W = 224;
const STATION_H = 104;
const INNER = 5 * PITCH + STATION_W;
const LINE = 20;
const RADII = [[12, 30, 10, 28], [28, 12, 34, 10], [10, 28, 12, 30], [30, 10, 28, 12], [12, 34, 10, 26], [26, 10, 30, 12]];
const CHIP_TEXT = STATION_W - 12 - 20;

// What each status of a link means, in the legend; only the statuses the loop uses are shown.
const LEGEND = [["ready", "on architect-os's main, with its scenarios"], ["next", "on architect-os's roadmap"], ["gap", "named as missing by architect-os"]];
// The sibling whose drawing of the loop the shared digest pins (loop-view.sha256).
export const PINNED_SELF = "ai-architect-mcp-codebase";

const LEAD = "Three repositories, one system: architect-os runs the loop, and Spec and Codebase each serve stations of it without calling each other.";

function stationSheet(loop, station, index, top) {
  const x = LEFT + index * PITCH;
  const zone = loop.zones[station.zone];
  const where = `station ${station.id}`;
  const parts = [`<g id="station-${esc(station.id)}">`, ...sheet(x, top, STATION_W, STATION_H, RADII[index], { fill: PAPER[zone.sheet] })];
  parts.push(say(x + 18, top + 30, "label", String(station.number).padStart(2, "0"), { fill: PAPER.quiet }));
  parts.push(say(x + STATION_W - 18, top + 30, "label", zone.word, { fill: PAPER[zone.ink], anchor: "end" }));
  parts.push(say(x + 18, top + 62, "brick-name", fit(station.name, "brick-name", STATION_W - 36, where)));
  if (station.commands.length > 0) {
    parts.push(say(x + 18, top + 88, "label", fit(station.commands.join(" · "), "label", STATION_W - 36, where), { fill: PAPER.quiet }));
  }
  parts.push("</g>");
  if (index > 0) {
    const y = top + STATION_H / 2;
    parts.push(`<line x1="${x - PITCH + STATION_W + 4}" y1="${y}" x2="${x - 6}" y2="${y}" stroke="${PAPER.quiet}" stroke-width="1.5" marker-end="url(#a)"/>`);
  }
  return parts;
}

function chips(loop, repository, top) {
  const parts = [];
  let bottom = top;
  loop.stations.forEach((station, index) => {
    let y = top;
    for (const link of loop.links.filter((each) => each.repository === repository && each.station === station.id)) {
      const x = LEFT + index * PITCH + 12;
      const lines = wrap(link.says, "brick-text", CHIP_TEXT, `link ${repository} ${station.id}`);
      parts.push(`<g data-status="${link.status}" data-to="${esc(station.id)}">`, square(x, y - 12, link.status));
      lines.forEach((line, i) => parts.push(say(x + 20, y + i * LINE, "brick-text", line, { fill: PAPER.text })));
      parts.push("</g>");
      y += lines.length * LINE + 12;
    }
    bottom = Math.max(bottom, y);
  });
  return { parts, bottom };
}

function lane(loop, repository, index, top, self) {
  const own = repository.id === self;
  const roleLines = wrap(repository.role, "brick-text", INNER - 48, `role ${repository.id}`);
  const roleTop = top + 60;
  const chipTop = roleTop + roleLines.length * LINE + 22;
  const linked = loop.links.some((link) => link.repository === repository.id);
  const row = linked ? chips(loop, repository.id, chipTop) : { parts: [], bottom: chipTop - 22 };
  const height = row.bottom - top + 10;
  const look = own ? { fill: PAPER.accentWash, stroke: PAPER.accent } : { fill: PAPER.sheet, stroke: PAPER.hair };
  const parts = [`<g id="lane-${esc(repository.id)}">`, ...sheet(LEFT, top, INNER, height, RADII[index + 1], look)];
  parts.push(say(LEFT + 24, top + 34, "brick-name", repository.id, { fill: own ? PAPER.accentInk : PAPER.title }));
  if (own) parts.push(say(LEFT + 24 + measure(repository.id, "brick-name") + 14, top + 34, "label", "THIS REPOSITORY", { fill: PAPER.accentInk }));
  roleLines.forEach((line, i) => parts.push(say(LEFT + 24, roleTop + i * LINE, "brick-text", line, { fill: PAPER.text })));
  parts.push(...row.parts, "</g>");
  return { parts, bottom: top + height };
}

export function loopDescription(loop, self = SELF) {
  const names = new Map(loop.stations.map((station) => [station.id, `${station.number}, ${station.name}`]));
  const links = loop.links.map((link) => `${link.repository} at station ${names.get(link.station)}: ${link.says} (${link.status}, brick ${link.bricks.join(" and ")})`);
  return `The loop of architect-os, in its six stations: ${loop.stations.map((station) => `${station.number}, ${station.name}`).join("; ")}. Under it, one lane per repository: architect-os, the host; ai-architect-mcp-spec; ai-architect-mcp-codebase. ${links.join("; ")}. The lane of ${self} is the one in the accent. ${loop.invariant} Each status is the one of the cited brick of ${loop.source.repository} at ${loop.source.commit.slice(0, 8)}. Generated from docs/diagrams/architect-os-loop.json; never edited by hand.`;
}

/**
 * Everything the loop view draws below its lockup, with its height and its
 * description: the part of the picture both siblings draw alike, so its digest
 * (layoutDigest) holds the two drawings to one picture.
 */
export function loopLayout(loop, self = SELF) {
  const body = [];
  const lead = wrap(LEAD, "brick-text", INNER, "lead");
  lead.forEach((line, i) => body.push(say(LEFT, 184 + i * LINE, "brick-text", line, { fill: PAPER.text })));
  const legendY = 184 + lead.length * LINE + 22;
  const used = new Set(loop.links.map((link) => link.status));
  const legend = legendLine(LEFT, legendY, LEGEND.filter(([status]) => used.has(status)));
  body.push(...legend.parts);
  const stationTop = legendY + 34;
  loop.stations.forEach((station, index) => body.push(...stationSheet(loop, station, index, stationTop)));
  let top = stationTop + STATION_H + 34;
  loop.repositories.forEach((repository, index) => {
    const drawn = lane(loop, repository, index, top, self);
    body.push(...drawn.parts);
    top = drawn.bottom + 24;
  });
  const invariant = wrap(loop.invariant, "brick-text", INNER, "invariant");
  invariant.forEach((line, i) => body.push(say(LEFT, top + 18 + i * LINE, "brick-text", line, { fill: PAPER.title })));
  top += 18 + invariant.length * LINE + 6;
  const source = `From docs/diagrams/architect-os-loop.json: the stations and bricks of ${loop.source.repository} at ${loop.source.commit.slice(0, 8)} (${loop.source.paths.join(", ")}). In the look of docs/diagrams/paper-look.json. Generated; never edited by hand.`;
  const footer = wrap(source, "legend", INNER, "source");
  footer.forEach((line, i) => body.push(say(LEFT, top + 16 + i * 17, "legend", line, { fill: PAPER.quiet })));
  const height = Math.ceil(top + 16 + footer.length * 17 + 24);
  return { body, height, desc: loopDescription(loop, self) };
}

/** The SHA-256 of the layout drawn for `self`: its description, its height, then each mark, one per line. */
export function layoutDigest(loop, self = PINNED_SELF) {
  const { body, height, desc } = loopLayout(loop, self);
  return sha256([desc, String(height), ...body].join("\n"));
}

export function renderLoop(loop, self = SELF) {
  const { body, height, desc } = loopLayout(loop, self);
  return svgDocument({
    width: WIDTH, height, title: TITLE, desc, from: "docs/diagrams/architect-os-loop.json",
    body: [...lockup(LEFT, KICKER, TITLE, INNER), ...body],
  });
}
