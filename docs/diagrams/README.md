# How the drawings are made

`pnpm diagrams` writes the drawings `spec-*.svg` of this folder, and the blocks of [README.md](../../README.md) and of the pages of [docs](../README.md) that stand between a `begin` and an `end` comment. None is edited by hand, and a test refuses one that is.

| Drawing | Source | Page |
| --- | --- | --- |
| `spec-hero.svg` | [`spec-hero.json`](spec-hero.json) | [README](../../README.md) |
| `spec-run.svg`, `spec-architecture.svg` | [`spec-structure.json`](spec-structure.json) | [How Spec works](../how-it-works.md) |
| `spec-delivery-flow.svg` | [`spec-slice.json`](spec-slice.json) | [What works today](../capabilities.md) |
| `spec-change.svg` | [`spec-change.json`](spec-change.json) | [How a change gets into main](../how-a-change-gets-in.md) |

A drawing says one thing in a few words, the `short` of each step in its source. Everything else the source holds is written under it, in full, on the page.

## What the generator refuses

- **A look of its own.** An element, attribute, colour or type size the paper look does not admit, and a text that touches another, meets a line, leaves its image, runs past its card or is too small where it is read: 10 px on a phone 390 px wide, 16 px in the column of the README for its banner.
- **A number typed by hand**, in digits or in words. The source says where the code holds it, and the generator reads it there.
- **A list the code contradicts.** The jobs of a change are compared with the workflows, the actions with `NextActionSchema`, and the proved programs with `rattle/tables.tsv`.
- **An example no file holds.** The words of an example are quoted from a file of the repository; those of the README's picture from the README, which a [test](../../scripts/portable-distribution.test.mjs) holds to what the packaged verifier answers.
- **A status without evidence.** A capability is `ready` only when the file names its code and a test that the suite runs, that declares the named test title and that carries the marker `spec-slice: <id>`. A `gap` and a `next` say what is missing, and a `next` names its entry in the [roadmap](../ROADMAP.md); either is refused while a test still carries the capability's marker.

The review that replaced the first, hand-drawn diagram is in [docs/audits](../audits/DIAGRAM_PLAYBOOK_REVIEW_2026-12-10.md).

## What comes from architect-os

The views are drawn in the look of architect-os. [`paper-look.json`](paper-look.json) holds it as data (colours, status looks, type scale, font advances, the closed list of SVG elements), derived from architect-os's paper kit. The views of the pages of `docs/` take its portrait scale, 720 units wide, to be read on a phone. The banner of the README, `spec-hero.svg`, is read on a computer: it is 838 by 340, the frame that the banners of architect-os, Spec and Codebase share. Each repository states that frame in its own source, here [`banner-kit.mjs`](../../scripts/diagrams/banner-kit.mjs), which gives its reasons and names the two others. [`three-repositories.svg`](three-repositories.svg) is architect-os's: it generates the file from its own data and refuses a text that touches another or meets a line. Spec and Codebase each hold a copy of it, byte for byte. [`shared-data.sha256`](shared-data.sha256) records the digest of both files: `shasum -a 256 -c shared-data.sha256`, run from `docs/diagrams`, checks the copies, and the generator refuses a file that differs from its record. No check reads architect-os: a new version of the picture is copied here by whoever makes it, with its record.
