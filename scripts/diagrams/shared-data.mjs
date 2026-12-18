/**
 * shared-data.mjs — the three files ai-architect-mcp-spec shares, byte for
 * byte, with ai-architect-mcp-codebase so that the diagrams of the three
 * repositories read as one system: docs/diagrams/paper-look.json (the look,
 * derived from architect-os's paper kit), docs/diagrams/architect-os-loop.json
 * (the stations of architect-os's loop and the place of each sibling in it) and
 * docs/diagrams/loop-view.sha256 (the digest of the loop view's layout, which
 * holds this repository's JavaScript drawing and Codebase's Python drawing to
 * the same picture).
 *
 * They are shared as data, never as code imported from another repository.
 * docs/diagrams/shared-data.sha256 records the SHA-256 of each, in the format
 * `shasum -a 256 -c` reads: a copy edited here without its record is refused by
 * name. What no check here can see is the sibling repository: keeping the two
 * copies equal is a copy made by hand, which `shasum -a 256 -c` run in each
 * repository confirms.
 */

import { createHash } from "node:crypto";

export const DIGEST_PATH = "docs/diagrams/shared-data.sha256";
export const LOOP_PATH = "docs/diagrams/architect-os-loop.json";
export const LOOP_VIEW_DIGEST_PATH = "docs/diagrams/loop-view.sha256";
export const SHARED_FILES = ["paper-look.json", "architect-os-loop.json", "loop-view.sha256"];
// The loop view lays out one sheet per station across its 1600 units, with one
// sheet shape each: a loop of another length is refused, not drawn past the edge.
export const STATION_COUNT = 6;

const LOOP_KEYS = {
  loop: ["about", "source", "zones", "stations", "repositories", "links", "invariant"],
  source: ["repository", "commit", "paths"],
  zone: ["word", "ink", "sheet"],
  station: ["id", "number", "name", "zone", "commands"],
  repository: ["id", "role"],
  link: ["repository", "station", "status", "bricks", "says"],
};
export const REPOSITORIES = ["architect-os", "ai-architect-mcp-spec", "ai-architect-mcp-codebase"];
const LINK_STATUSES = ["ready", "next", "gap"];
const STATUS_WORD = /\b(ready|gap|next)\b/i;
const SAFE_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const isText = (v) => typeof v === "string" && v.trim().length > 0;
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/** Every reason the recorded digests do not hold: a missing or malformed record, a file missing or changed. */
export function checkDigests(repo) {
  const errors = [];
  const record = repo.read(DIGEST_PATH);
  if (record === undefined) return [{ code: "SHARED_DIGEST_MISSING", where: DIGEST_PATH }];
  const lines = record.split("\n").filter((line) => line !== "");
  const named = lines.map((line) => /^([0-9a-f]{64}) {2}([a-z0-9.-]+)$/.exec(line));
  if (named.some((match) => match === null) || named.map((m) => m?.[2]).join(",") !== SHARED_FILES.join(",")) {
    return [{ code: "SHARED_DIGEST_MALFORMED", where: DIGEST_PATH }];
  }
  for (const [, digest, name] of named) {
    const text = repo.read(`docs/diagrams/${name}`);
    if (text === undefined) errors.push({ code: "SHARED_FILE_MISSING", where: name });
    else if (sha256(text) !== digest) errors.push({ code: "SHARED_FILE_CHANGED", where: name });
  }
  return errors;
}

function keysOf(kind, value, where, errors) {
  if (!isObject(value)) {
    errors.push({ code: "LOOP_NOT_OBJECT", where });
    return false;
  }
  for (const key of LOOP_KEYS[kind]) if (!(key in value)) errors.push({ code: "LOOP_MISSING_KEY", where: `${where}.${key}` });
  for (const key of Object.keys(value)) if (!LOOP_KEYS[kind].includes(key)) errors.push({ code: "LOOP_UNKNOWN_KEY", where: `${where}.${key}` });
  return true;
}

/**
 * Every reason the loop file is refused, as `{code, where}`. `colours` are the
 * colour names of the look, which a zone's ink and sheet must name.
 */
export function validateLoop(loop, colours) {
  const errors = [];
  if (!keysOf("loop", loop, "loop", errors)) return errors;
  if (keysOf("source", loop.source, "source", errors) && !/^[0-9a-f]{40}$/.test(loop.source.commit)) {
    errors.push({ code: "LOOP_BAD_COMMIT", where: "source.commit" });
  }
  if (!isObject(loop.zones)) return [...errors, { code: "LOOP_NOT_OBJECT", where: "zones" }];
  for (const [id, zone] of Object.entries(loop.zones)) {
    if (!keysOf("zone", zone, `zones.${id}`, errors)) continue;
    if (!(zone.ink in colours) || !(zone.sheet in colours)) errors.push({ code: "LOOP_UNKNOWN_COLOUR", where: `zones.${id}` });
  }
  for (const key of ["stations", "repositories", "links"]) {
    if (!Array.isArray(loop[key])) return [...errors, { code: "LOOP_NOT_LIST", where: key }];
  }
  if (loop.stations.length !== STATION_COUNT) errors.push({ code: "LOOP_STATION_COUNT", where: "stations" });
  const stations = new Set();
  loop.stations.forEach((station, index) => {
    const where = `stations[${index}]`;
    if (!keysOf("station", station, where, errors)) return;
    if (!SAFE_ID.test(station.id) || stations.has(station.id)) errors.push({ code: "LOOP_BAD_ID", where });
    stations.add(station.id);
    if (station.number !== index + 1) errors.push({ code: "LOOP_STATION_ORDER", where });
    if (!isText(station.name) || STATUS_WORD.test(station.name)) errors.push({ code: "LOOP_BAD_TEXT", where: `${where}.name` });
    if (!(station.zone in loop.zones)) errors.push({ code: "LOOP_UNKNOWN_ZONE", where });
    if (!Array.isArray(station.commands) || !station.commands.every(isText)) errors.push({ code: "LOOP_BAD_TEXT", where: `${where}.commands` });
  });
  const ids = loop.repositories.map((repository) => repository?.id);
  if (ids.join(",") !== REPOSITORIES.join(",")) errors.push({ code: "LOOP_REPOSITORIES", where: "repositories" });
  loop.repositories.forEach((repository, index) => {
    if (keysOf("repository", repository, `repositories[${index}]`, errors) && !isText(repository.role)) {
      errors.push({ code: "LOOP_BAD_TEXT", where: `repositories[${index}].role` });
    }
  });
  loop.links.forEach((link, index) => {
    const where = `links[${index}]`;
    if (!keysOf("link", link, where, errors)) return;
    if (!REPOSITORIES.slice(1).includes(link.repository)) errors.push({ code: "LOOP_UNKNOWN_REPOSITORY", where });
    if (!stations.has(link.station)) errors.push({ code: "LOOP_UNKNOWN_STATION", where });
    if (!LINK_STATUSES.includes(link.status)) errors.push({ code: "LOOP_BAD_STATUS", where });
    if (!Array.isArray(link.bricks) || link.bricks.length === 0 || !link.bricks.every((brick) => SAFE_ID.test(brick))) {
      errors.push({ code: "LOOP_WITHOUT_BRICK", where });
    }
    if (!isText(link.says) || STATUS_WORD.test(link.says)) errors.push({ code: "LOOP_BAD_TEXT", where: `${where}.says` });
  });
  if (!isText(loop.invariant)) errors.push({ code: "LOOP_BAD_TEXT", where: "invariant" });
  return errors;
}
