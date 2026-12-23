// Written by rattle/server_runs, a proved program. Do not edit: CI proves it, runs it and compares.
export const SERVER_RUNS_TABLE = `start	limited	is_number	has_room	start
start	0	0	0	starts
start	0	0	1	starts
start	0	1	0	starts
start	0	1	1	starts
start	1	0	0	run_limit_invalid
start	1	0	1	run_limit_invalid
start	1	1	0	run_capacity_exceeded
start	1	1	1	starts
grounding	given	planning	reviewed	grounding
grounding	0	0	0	absent
grounding	0	0	1	absent
grounding	0	1	0	absent
grounding	0	1	1	absent
grounding	1	0	0	plan_grounding_requires_step
grounding	1	0	1	plan_grounding_requires_step
grounding	1	1	0	read
grounding	1	1	1	plan_define_mismatch
memory	idle	finished	written	memory
memory	0	0	0	stays
memory	0	0	1	stays
memory	0	1	0	stays
memory	0	1	1	stays
memory	1	0	0	stays
memory	1	0	1	leaves
memory	1	1	0	dropped
memory	1	1	1	dropped
file	partial	in_use	ended	abandoned	file
file	0	0	0	0	kept
file	0	0	0	1	removed
file	0	0	1	0	removed
file	0	0	1	1	removed
file	0	1	0	0	kept
file	0	1	0	1	kept
file	0	1	1	0	kept
file	0	1	1	1	kept
file	1	0	0	0	kept
file	1	0	0	1	removed
file	1	0	1	0	kept
file	1	0	1	1	removed
file	1	1	0	0	kept
file	1	1	0	1	removed
file	1	1	1	0	kept
file	1	1	1	1	removed
`;
