// Written by rattle/asked_again, a proved program. Do not edit: CI proves it, runs it and compares.
export const ASKED_AGAIN_TABLE = `held	before	counts	held
held	0	0	0
held	0	1	1
held	1	0	1
held	1	1	1
round	nothing_open	fewer	allowance_left	brings_new	round
round	0	0	0	0	ended
round	0	0	0	1	ended
round	0	0	1	0	ended
round	0	0	1	1	charged
round	0	1	0	0	fewer
round	0	1	0	1	fewer
round	0	1	1	0	fewer
round	0	1	1	1	fewer
round	1	0	0	0	settled
round	1	0	0	1	settled
round	1	0	1	0	settled
round	1	0	1	1	settled
round	1	1	0	0	settled
round	1	1	0	1	settled
round	1	1	1	0	settled
round	1	1	1	1	settled
reply	usable	heard_before	reply
reply	0	0	again
reply	0	1	refused
reply	1	0	taken
reply	1	1	taken
plan_draft	covered	sent_back	names_refusal	heard_before	plan_draft
plan_draft	0	0	0	0	unusable
plan_draft	0	0	0	1	unusable
plan_draft	0	0	1	0	again
plan_draft	0	0	1	1	unusable
plan_draft	0	1	0	0	unusable
plan_draft	0	1	0	1	unusable
plan_draft	0	1	1	0	again
plan_draft	0	1	1	1	unusable
plan_draft	1	0	0	0	reviewed
plan_draft	1	0	0	1	reviewed
plan_draft	1	0	1	0	reviewed
plan_draft	1	0	1	1	reviewed
plan_draft	1	1	0	0	repeated
plan_draft	1	1	0	1	repeated
plan_draft	1	1	1	0	repeated
plan_draft	1	1	1	1	repeated
section_draft	passes	calibrated	attempt_left	progress	section_draft
section_draft	0	0	0	0	failed
section_draft	0	0	0	1	again
section_draft	0	0	1	0	failed
section_draft	0	0	1	1	again
section_draft	0	1	0	0	failed
section_draft	0	1	0	1	failed
section_draft	0	1	1	0	again
section_draft	0	1	1	1	again
section_draft	1	0	0	0	passed
section_draft	1	0	0	1	passed
section_draft	1	0	1	0	passed
section_draft	1	0	1	1	passed
section_draft	1	1	0	0	passed
section_draft	1	1	0	1	passed
section_draft	1	1	1	0	passed
section_draft	1	1	1	1	passed
finding	same_subject	earlier_cites	later_cites	same_source	one_in_other	finding
finding	0	0	0	0	0	different
finding	0	0	0	0	1	different
finding	0	0	0	1	0	different
finding	0	0	0	1	1	different
finding	0	0	1	0	0	different
finding	0	0	1	0	1	different
finding	0	0	1	1	0	different
finding	0	0	1	1	1	different
finding	0	1	0	0	0	different
finding	0	1	0	0	1	different
finding	0	1	0	1	0	different
finding	0	1	0	1	1	different
finding	0	1	1	0	0	different
finding	0	1	1	0	1	different
finding	0	1	1	1	0	different
finding	0	1	1	1	1	different
finding	1	0	0	0	0	came_back
finding	1	0	0	0	1	came_back
finding	1	0	0	1	0	came_back
finding	1	0	0	1	1	came_back
finding	1	0	1	0	0	different
finding	1	0	1	0	1	different
finding	1	0	1	1	0	different
finding	1	0	1	1	1	different
finding	1	1	0	0	0	different
finding	1	1	0	0	1	different
finding	1	1	0	1	0	different
finding	1	1	0	1	1	different
finding	1	1	1	0	0	different
finding	1	1	1	0	1	different
finding	1	1	1	1	0	different
finding	1	1	1	1	1	came_back
`;
