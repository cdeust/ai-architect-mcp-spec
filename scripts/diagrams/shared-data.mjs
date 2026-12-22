/**
 * shared-data.mjs — the two files ai-architect-mcp-spec holds from architect-os,
 * so that the diagrams of the three repositories read as one system:
 * docs/diagrams/three-repositories.svg, the picture of one request that crosses
 * them, which architect-os generates and holds to its data (npm run
 * diagram:architecture there) and which this repository and
 * ai-architect-mcp-codebase each copy byte for byte; and
 * docs/diagrams/paper-look.json, the look of this repository's own views,
 * derived from architect-os's paper kit.
 *
 * docs/diagrams/shared-data.sha256 records the SHA-256 of each, in the format
 * `shasum -a 256 -c` reads: a copy edited here without its record is refused by
 * name. No check here reads the other repository: a new version is copied by
 * hand, with its digest.
 */

import { createHash } from "node:crypto";

export const DIGEST_PATH = "docs/diagrams/shared-data.sha256";
export const SHARED_VIEW_PATH = "docs/diagrams/three-repositories.svg";
export const SHARED_FILES = ["three-repositories.svg", "paper-look.json"];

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

const NAMED = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&#39;": "'", "&amp;": "&" };

/** What the shared picture says of itself, for a reader who does not see it; refused when it says nothing. */
export function sharedDescription(svg) {
  const said = /<desc id="d">([^<]+)<\/desc>/.exec(svg)?.[1];
  if (said === undefined) throw new Error(`SHARED_VIEW_WITHOUT_DESCRIPTION: ${SHARED_VIEW_PATH}`);
  return said.replace(/&(?:lt|gt|quot|apos|#39|amp);/g, (entity) => NAMED[entity]);
}
