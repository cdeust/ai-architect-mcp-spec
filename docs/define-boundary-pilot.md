# Define boundary pilot

The host drives the stdio server built from the producer baseline `e6bdbbbce6b6e90941e59aabe6f38378c4168ee4`. The [delivery-command fixture](../packages/mcp-server/src/__tests__/fixtures/define-delivery-command.json) records the source of the design-derived intent, questions, answers and drafts. The [stdio test](../packages/mcp-server/src/__tests__/define-boundary-stdio.test.ts) substitutes local responses for external actions and writes the exported artifacts to an isolated directory. The [ordered trace](../packages/mcp-server/src/__tests__/__snapshots__/define-boundary-stdio.test.ts.snap) retains repeated actions and uses artifact names in place of run-specific paths.

| Probe | Observed baseline |
|---|---|
| Delivery-command draft | MCP exposes clarification, section generation, file export, self-check and the implementation gate in that order. The host receives `01-prd.md` and `10-verification-report.md`. Self-check reports `needs_attention`. |
| Restart at the gate | The same run ID returns the same saved decision prompt and full state after a server restart. The host stops at the prompt. |
| Semantically empty draft | The same input with each draft set to `ok` yields no external self-check action, reports `passed` with a hard-output score of `1.00`, and reaches the implementation gate. |
| Incompatible quantities in separate sections | The document verifier returns `contradictory_requirements` for one hour versus three hours. |
| Incompatible publication decisions in separate sections | The document verifier does not emit `contradictory_requirements` for automatic publication versus stopping before publication with `--until ci`. |

The test reaches the producer's implementation gate through MCP stdio. The architect-os Define consumer and its versioned input fixture remain to be exercised.

The corrective replay verifies two deterministic blockers. A supplied requirements or acceptance section with no numbered definition lowers the score and requires an explicit override at the implementation gate. Opposing publication instructions also require an explicit override when two sections name the same flag, value and publication target using the tested conditional prose format. The gate reports the findings and rejects a plain `Implement` answer. A resumed pending run is checked against the same rules. The positive pilot retains its original action trace and pre-decision report.

The architect-os step reader at revision `be492ac325aad604f073c7cb9613cda67b7952ce` reads `step.json` and `brief.md` after planning. A replay against that revision passed three negative-control scenarios (22 steps). A missing `step.json`, a schema-invalid `step.json` and a missing `brief.md` each returned exit 2 without creating a session. These scenarios exercise the post-Plan step reader.

From the producer root, run `pnpm build` followed by `pnpm exec vitest run packages/mcp-server/src/__tests__/define-boundary-stdio.test.ts`.

## Define v1

A host can opt into planning data by calling `get_pipeline_state` with its `run_id` and `format: "define_handoff_v1"`. The response has one `handoff` object with `version: 1`, `run_id`, `requirements` and `acceptance`, and `tickets` when the run generated them. Each requirement has `id` and `text`. Each acceptance criterion adds `requirement_ids`. Each ticket has `id` (`TICKET-001` to `TICKET-999`), `story_points` (a positive Fibonacci safe integer), `depends_on` and `acceptance_ids`, in that order; the titles and descriptions stay in `07-jira-tickets.md`. The schema rejects unknown fields, duplicate IDs or links, unresolved references, requirements without acceptance coverage, unknown prerequisites or criteria and dependency cycles. The tickets are structurally checked; their estimates are not judged.

End the criterion's text with its explicit references in parentheses, for example `Check the receipt (FR-001, NFR-002).` A mention inside the criterion, example code, comments or a link destination does not supply traceability.

Read the handoff while the implementation question is pending, or after the run finished: every exit of the gate keeps the Define that passed (`passed_define`), and a finished run serves it while the checkpoint still projects the same document and intent and its terminal action agrees with the retained verification, until the finished run is dropped. The kept Define is served from the moment the gate advances, including while the run records its summary before `done`. An automatic completion saved before snapshots existed is still projected from its state and its `done` action. A finished run that kept no Define is refused with the document's or the ticket result's reason when there is one. The producer requires passed PRD sections, a passed self-check, individual verification evidence for the evaluated claims, and a current document and verification policy that permit the handoff; for a finished run, that readiness was judged when the gate advanced.

| Code | Cause |
| --- | --- |
| `define_not_pending` | No pending implementation question and no Define kept when the run finished (outside the automatic-completion exception above), and no document or ticket reason to give. |
| `define_not_ready` | Missing or failed evidence or policy; a terminal action that disagrees with the retained verification; a checkpoint that no longer projects the kept Define; `jira_tickets_invalid`, `jira_tickets_missing` or `jira_tickets_skipped` when the run's ticket result failed; a scope review that is not clear: the message names every finding, one line each (each uncovered condition, each conflicting exclusion and requirement, quoted), or the reason the review holds none (`incomplete_evidence`, `reply_refused (<cause>)`). |
| `define_document_invalid` | The schema (including `TICKET_*` codes), a blocking document rule, or `sourced_publication_policy`. |

A handoff longer than one response comes by pages of its text: `{run_id, text, __page}`, read again with `text_offset: __page.next_offset` until it is `null`; `__page.text_sha256` is the digest of the whole text. The read preserves the saved decision and action order. Hosts keep command arguments and executor policy in their own trusted configuration.

The original delivery fixture fails the Define v1 read. A second deterministic replay adds the three acceptance references to its testing draft and produces the handoff before and after restart. The stdio suite can also run against a reconstructed plugin by setting `PRD_GEN_TEST_PLUGIN_ROOT` to the staged plugin root containing `.mcp.json`.

## Sourced decisions

Drafts receive a shared register built from the feature description and recorded clarification answers. Each source has an ID of `user-request` or `clarification:<round>:<position>`. Position is one-based in the saved clarification list. Question text provides context and the answer supplies evidence. The register retains unclassified answers and groups matching policy values with their sources. Saved actions can be replayed, and subsequent drafts derive the register from the saved state.

The comparison covers explicit conditional publication statements in Markdown prose and numbered definitions, including requirement tables. The instruction ``With `--until ci`, never publish the verified commit.`` forbids publication of that target. Adding `automatically` narrows the refusal. The comparison matches the same flag, value and target and skips block quotes and code blocks. Explicit register citations in a Source or Traceability cell must exist. If the register contains a decision for that flag and target, the citation must support the stated policy.

Define removes an HTML quotation from normative text only when a matching `</blockquote>` closes it. Unpaired tags remain in the text. An opener in a list item, table cell or heading can pair only within that container. Two literal mentions at the document root, an opener followed later by a closer, therefore form a quotation across the intervening blocks. Use inline code to document those tags as separate examples.

An opposing draft uses the existing validation retry. Conflicting human decisions stay visible together and block the v1 handoff. The producer checks these findings again when reading a saved gate. A dedicated stdio variant names the publication target in the clarification answer and covers retry, restart and refusal.
