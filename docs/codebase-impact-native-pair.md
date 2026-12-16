# Optional Codebase impact context for planning

Spec accepts host-supplied Codebase observations as advisory data, not a proof
of implementation, an attestation, a Plan verdict or an approval. It does not
run Codebase, open a repository, or receive the host’s report path. Consumers
that do not opt in retain the ordinary planning surface.

## MCP contract

1. Check `tools/list` for `start_pipeline.impact_evidence_v1` and the
   `get_pipeline_state` format `plan_impact_context_v1`. Send the optional
   packet with a `plan_step`: `{expected, evidence}`. Obtain the expected
   commit, tree, repository-relative paths and target symbol independently
   from the evidence report. The shape and 8 KiB input bound are validated
   before allocating a run. The report must be fresh and match the requested
   snapshot and scope.
2. On accepted startup, compare the normalized report SHA-256 with
   `state_summary.impact_evidence_v1_sha256`. The same advisory projection
   accompanies both the draft and the independent review. This is not a new
   tool request and does not change the Plan proposal digest or review format.
3. For display, request `get_pipeline_state` with the original `run_id`,
   `plan_step` and `format: "plan_impact_context_v1"`. Verify the returned run,
   step, snapshot, scope and `impact.evidence_sha256` before using the data.
   `supplied_not_attested` and `approval_binding: none` describe the boundary.
   The report is a lower bound, including when observations are incomplete or
   truncated. Never infer absence of impact from an empty or partial report.

### Normalized report digest

Hash the compact UTF-8 JSON serialization of `evidence` alone (no trailing
line feed). Recursively order object keys by JavaScript string order (UTF-16
code units), sort `snapshot.paths` in the same order, and sort `facts` by
`caller`. Serialize using JavaScript `JSON.stringify` conventions. Do not
include `expected`, run or Step identifiers, or the projection fields
`evidence_sha256`, `provenance` and `approval_binding`. The adjacent golden
fixture has digest
`4d0b69a61ab7b556f945b355c70f7385af0495c6fc6d7cd53d7cbafce5f2e3f1`.

A stale or mismatched packet is not applicable; do not silently reuse the
report on another snapshot. A run without applicable context returns
`plan_impact_unavailable` on this sideband. The legacy `codebase_path` input
remains unsupported on a planning run.

Architect OS consumption requires its own compatible pin and host integration.
The adjacent [nominal fixture](./codebase-impact-native-pair.fixture.json) was
derived from the Codebase MCP. It illustrates one observed call and two
different snapshots; it is not a live reviewed Plan or an attestation.
