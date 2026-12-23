# A rule on the whole document is held to the draft that breaks it

- **Date:** 2026-12-22
- **Decided by:** cdeust, who asked that Spec return no more false refusals.
- **Applies to:** the document-level rules of `@prd-gen/validation`
  (`DOCUMENT_LEVEL_RULES`, 13 rules) in a planning run, and `validate_prd_document`.

## Context

Thirteen rules read the whole PRD: a criterion for each requirement, a test for each
criterion, a bound for each quality. They ran once, on the finished document, after every
section was drafted and every claim judged. A violation found there refuses the Define, and
nothing repairs it: the revision rounds answer the judges, not these rules.

A real Define was replayed on 22 December 2026 to measure what refuses it: Intent
`launcher-root-cucumber-proof` of architect-os, the policy, the code observations and the
bundle of commit `5eeef8a`.

| Measure | Value |
|---|---|
| Sections accepted at their first draft | 11 of 11 |
| Claims judged | 31: 16 `PASS`, 15 `SPEC-COMPLETE`, no `FAIL`, no `INCONCLUSIVE` |
| Status of the run | `needs_attention`: refused |
| Finding of the scope review | A missing edge case. Justified, and the revision rounds repair it |
| Finding of a document rule | `measurable_requirements`, on NFR-002. **False**, and no round follows it |

NFR-002 says: "Minimal edit: in `step-admission.ts`, only the `LAUNCHER_CHECKOUT`
calculation and the imports it needs change. Measured by reading the diff of that file."
The rule read "minimal" as a quality without a bound. The sentence gives the bound: it names
the whole set of what may change.

Checking the rules against the kinds of PRD found a second false refusal. A `proposal` and a
`poc` have no testing section, and `ac_to_test_coverage` asks every document for a test of
each criterion: no Define of these two kinds could pass.

The stand-in models of the replay are not the hosted ones, so its verdicts are no measure of
the hosted judges. The rules are deterministic: what they refuse does not depend on a model.

## Decision

1. **A set named whole bounds an extent.** "Minimal" beside *only*, *nothing else*, *no
   other*, *uniquement*, *aucun autre* and their like (`exclusiveTerms`) is measurable: the
   diff decides. It bounds no other quality: "fast, only for admins" is still refused. The
   text of a code span is not read, as before.
2. **A rule is not held against a document that cannot satisfy it.** Three rules ask for
   something a later section brings: `fr_to_ac_coverage` and `ac_numbering` the acceptance
   criteria, `ac_to_test_coverage` the testing section. `applicableDocumentRules` leaves such
   a rule out when the plan holds no such section. A section that is planned and failed still
   counts: the rule applies.
3. **The other rules run on each draft of a planning run**, beside the sections that passed
   before it. A violation goes back to the drafter of the section that brings it, like those
   of its own rules, while its drafts bring progress. It is found before the next section is paid
   for. The finished document is still checked whole.
4. **A retry carries these messages whole**, whatever their length. Until 2026-12-23 their
   room was reserved in a share of each section; the shares are gone, since a draft longer
   than one response is read by pages
   ([work-follows-its-input.md](work-follows-its-input.md)).
5. **`validate_prd_document` accepts the kind of the PRD** (`prd_context`), so a proposal
   checked by hand gets the answer its run gets. Without it, every rule applies, as before.
6. **User stories no longer ask for criteria.** Their guidance asked for an "AC-XXX list per
   story" while the common rules say to define each identifier once: a drafter that obeyed
   both could not. The guidance now asks for the requirements a story serves.

7. **A rule charges a section with nothing another section wrote.** Two rules joined the text
   of the sections before they read it, so the text of one counted in the other. Review 1 of
   pull request 510 found both; each was then reproduced.
   - `sp_arithmetic` added the last number of every requirements and deployment row to the
     story points of the timeline. With a priority `P1` and phases of 8 and 5, the total 13
     was refused ("sum to 14") and 14 broke the rule of the section: no total passed. A
     table total is now read by the pass of its own section alone, which already read it.
     The pass over the document keeps the prose total of the user stories, which no section
     reads.
   - `ac_numbering` read `AC-17` of "NIST AC-17", in any section, as the seventeenth
     criterion. It now reads the sections that define the criteria and test them.

8. **The three notes of the same review** are decided here.
   - `validate_prd_document` counts the sections it is given beside those of the kind. A
     `tiny` run plans a testing section for a `proposal`, whose own plan has none: the check
     by hand left `ac_to_test_coverage` out where the run applied it.
   - `dependency_targets_defined` refuses a requirement that depends on an item a later
     section would define. The rule is kept: when the requirements are drafted no later
     section exists, so its identifier is a guess, right by chance. The guidance of the
     requirements now says it: *Depends On* names the identifiers of its own table.
   - "The interface is minimal; only admins can open it" still passes. A pattern cannot tell
     whose set "only" names, and cutting at the sentence would refuse again "Minimal edit.
     Nothing else changes.", which is measurable. A false pass is still read by the judges of
     the claim; a false refusal costs the section a draft and has no reader.

9. **The notes of the second review** close what point 7 left open.
   - The pass of the deployment section read `ac_numbering` too: a rollout that watches
     `AC-001` and `AC-004` was refused for the two between. A deployment cites criteria and
     numbers none, so the rule leaves its list.
   - `sp_not_in_fr_table` knew the column as "Story Points" only, so a wrong total under a
     header `SP` was read by no pass once the tables were no longer joined. `SP` is now that
     column in the header of a requirements table whose column holds amounts, and nowhere
     else: SAML calls a service provider `SP`.

10. **A rule about tables reads tables** (2026-12-23, issue #512). The rule of point 9 took
    any line shaped like a row for a header: a data row, or a line of a fenced example,
    whose cells were `ID` and `SP` refused a document without such a column. The headers now
    come from the block tree the requirement definitions are read from
    (`section-tables.ts`), which knows a table by its delimiter row and leaves fenced blocks and
    quotations out, in Markdown or between the tags of an HTML one: a quoted table is what the
    document cites (review of pull request 519). A table is quoted when the quotation holds
    its whole header; one inside a cell leaves the table a table. So do
    those that spell the unit out: a requirement that says "the board shows the
    Story Points of a sprint" was refused for its own words, a table written without its outer
    bars was not read, and an indented example was. A column `ID` does not make a table one of
    requirements, since a table of services with a numeric `SP` has one too: a header of
    `REQUIREMENT_HEADERS`, or a row whose first cell identifies an `FR` or an `NFR`, does
    (review of pull request 518). `NFR-LATENCY-01` identifies one too; `FR-PARIS-01` does not,
    since `FR` is also the code of France.
    Eight other rules read lines the same way; they now read the same tree, or the lines
    outside fences: `fr_traceability`,
    `risk_mitigation_completeness`, `duplicate_requirement_ids`, `no_self_referencing_deps`,
    `sp_arithmetic`, `uneven_sp_distribution`, and the matrix rows and definitions of
    `test_traceability_integrity` and `fr_to_ac_coverage`.

What runs at the draft in a planning run is point 3 alone. The rules themselves, as points 1,
2 and 6 to 10 state them, are those of every run: an interactive one applies them to each
section it drafts, and to the finished document, whose report its operator reads.

### What was rejected

- *Another revision round for these rules.* A round judges the whole document again: the
  price of the review, for a defect a pattern finds in the draft.
- *Removing "minimal" from the lexicon.* "The interface is minimal" states nothing a reader
  can decide. The rule is right there.
- *Leaving out the requirements rows alone*, as review 1 proposed. A rollout step of
  "10 minutes" in the deployment table counts in the total of the timeline the same way.
- *Making these findings advisory.* A requirement without a criterion then reaches the
  operator as a finished Define.

## Result

Measured on the texts of the same replay, with this change:

| Text | Before | After |
|---|---|---|
| The 11 sections, each checked when drafted | not checked | no violation |
| The finished document | refused (`measurable_requirements`) | no blocking violation |
| The same requirements and criteria as a `proposal` or a `poc` | refused (`ac_to_test_coverage`) | no blocking violation |

Measured on the example of review 1 (two requirements, one of them `P1`; phases of 8 and 5):

| Text | Before | After |
|---|---|---|
| A timeline whose total says 13, the right one | refused ("sum to 14") | no violation |
| The same after a deployment step of "10 minutes" | refused | no violation |
| A timeline whose total says 14 | refused, by the timeline alone: the joined rows sum to 14 | refused, by the timeline |
| Criteria `AC-001` and `AC-002` after "NIST AC-17" in another section | refused (14 criteria missing) | no violation |

What is no longer read: a story-point total in a requirements table, where `sp_not_in_fr_table`
forbids the column, and the numbering of criteria written outside their section.

What this does not show: how often a hosted drafter breaks one of these rules, and how many
attempts it needs to repair it. The attempt log of each section records it.
