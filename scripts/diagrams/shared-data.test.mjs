/** The look and the shared picture are data, held to their recorded digests, and the picture is passive. */

import { describe, expect, it } from "vitest";
import { generate, main } from "./spec-diagrams.mjs";
import { DIGEST_PATH, SHARED_VIEW_PATH, checkDigests, sha256 } from "./shared-data.mjs";
import { LOOK } from "./svg-kit.mjs";
import { REPO, SLICE, overlay } from "./test-support.mjs";

describe("the look and the picture are shared as data, byte for byte", () => {
  const DIGESTS = REPO.read(DIGEST_PATH);
  const LOOK_TEXT = REPO.read("docs/diagrams/paper-look.json");
  const PICTURE = REPO.read(SHARED_VIEW_PATH);

  it("records the SHA-256 of each shared file, in the order and format shasum -c reads", () => {
    expect(DIGESTS).toBe(`${sha256(PICTURE)}  three-repositories.svg\n${sha256(LOOK_TEXT)}  paper-look.json\n`);
    expect(checkDigests(REPO)).toEqual([]);
    expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("names the architect-os commit and files the look was read from", () => {
    expect(LOOK.source.repository).toBe("cdeust/architect-os");
    expect(LOOK.source.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(LOOK.source.paths).toEqual(["features/support/paper-kit.ts", "features/scripts/architecture-loop.py"]);
    expect(SLICE.architect_os.commit).toBe(LOOK.source.commit);
    expect(LOOK.portrait.source.repository).toBe("cdeust/architect-os");
    expect(LOOK.portrait.source.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(LOOK.portrait.source.paths).toEqual(["features/support/paper-kit.ts", "features/support/card-kit.ts"]);
  });

  it("holds the scale the shared picture says it is drawn in, so the views of this repository read like it", () => {
    const said = [...PICTURE.matchAll(/^([a-z-]+) = (\d+)(?: (serif|mono))?$/gm)].map(([, role, size, family = "sans"]) => [role, Number(size), family]);
    expect(said).toEqual(Object.entries(LOOK.portrait.type).map(([role, { size, family }]) => [role, size, family]));
    expect(PICTURE).toMatch(new RegExp(`^<svg [^>]*viewBox="0 0 ${LOOK.portrait.width} `));
  });

  const broken = [
    ["a look edited here alone", { "docs/diagrams/paper-look.json": LOOK_TEXT.replace("#cf6e39", "#cf6e3a") }, [{ code: "SHARED_FILE_CHANGED", where: "paper-look.json" }]],
    ["a picture edited here alone", { [SHARED_VIEW_PATH]: PICTURE.replace("three repositories", "four repositories") }, [{ code: "SHARED_FILE_CHANGED", where: "three-repositories.svg" }]],
    ["a shared file removed", { [SHARED_VIEW_PATH]: undefined }, [{ code: "SHARED_FILE_MISSING", where: "three-repositories.svg" }]],
    ["no digest record", { [DIGEST_PATH]: undefined }, [{ code: "SHARED_DIGEST_MISSING", where: DIGEST_PATH }]],
    ["a record in another order", { [DIGEST_PATH]: DIGESTS.split("\n").reverse().join("\n") }, [{ code: "SHARED_DIGEST_MALFORMED", where: DIGEST_PATH }]],
    ["a record with one space", { [DIGEST_PATH]: DIGESTS.replace("  paper", " paper") }, [{ code: "SHARED_DIGEST_MALFORMED", where: DIGEST_PATH }]],
    ["a record with a short digest", { [DIGEST_PATH]: DIGESTS.slice(2) }, [{ code: "SHARED_DIGEST_MALFORMED", where: DIGEST_PATH }]],
    ["a record naming a third file", { [DIGEST_PATH]: `${DIGESTS}${"a".repeat(64)}  extra.json\n` }, [{ code: "SHARED_DIGEST_MALFORMED", where: DIGEST_PATH }]],
  ];
  it.each(broken)("refuses %s, and draws nothing", (_name, files, expected) => {
    const repo = overlay(files);
    expect(checkDigests(repo)).toEqual(expected);
    const lines = [];
    expect(main([], repo, () => {}, (line) => lines.push(line))).toBe(2);
    expect(lines).toEqual(expected.map((error) => `${error.code} ${error.where}`));
    expect(generate(repo).views.size).toBe(0);
  });

  it("holds a passive picture: no script, no link, nothing loaded from elsewhere", () => {
    const active = /href|url\(|@import|<script|<foreignObject|<image|\son[a-z]+=/i;
    expect(REPO.read(SHARED_VIEW_PATH)).not.toMatch(active);
    for (const held of ['<a href="x">', '<style>@import "x"</style>', "<script>", "<foreignObject>", '<image x="0"/>', '<g onload="x">', 'fill="url(#x)"']) expect(held).toMatch(active);
  });

  it("refuses a picture that says nothing, with exit 2", () => {
    const picture = REPO.read(SHARED_VIEW_PATH).replace(/<desc id="d">[^<]+<\/desc>/, "");
    const record = REPO.read(DIGEST_PATH).replace(sha256(REPO.read(SHARED_VIEW_PATH)), sha256(picture));
    const lines = [];
    expect(main([], overlay({ [SHARED_VIEW_PATH]: picture, [DIGEST_PATH]: record }), () => {}, (line) => lines.push(line))).toBe(2);
    expect(lines).toEqual([`SHARED_VIEW_WITHOUT_DESCRIPTION: ${SHARED_VIEW_PATH}`]);
  });
});
