// Written by rattle/verification_policy, a proved program. Do not edit: CI proves it, runs it and compares.
export const VERIFICATION_POLICY_TABLE = `status	define_finding	blocking_claim	unsampled	unsampled_asks	unsampled_blocks	disagreement	disagreement_asks	disagreement_blocks	status
status	0	0	0	0	0	0	0	0	pass
status	0	0	0	0	0	0	0	1	pass
status	0	0	0	0	0	0	1	0	pass
status	0	0	0	0	0	0	1	1	pass
status	0	0	0	0	0	1	0	0	pass
status	0	0	0	0	0	1	0	1	blocked
status	0	0	0	0	0	1	1	0	needs_attention
status	0	0	0	0	0	1	1	1	blocked
status	0	0	0	0	1	0	0	0	pass
status	0	0	0	0	1	0	0	1	pass
status	0	0	0	0	1	0	1	0	pass
status	0	0	0	0	1	0	1	1	pass
status	0	0	0	0	1	1	0	0	pass
status	0	0	0	0	1	1	0	1	blocked
status	0	0	0	0	1	1	1	0	needs_attention
status	0	0	0	0	1	1	1	1	blocked
status	0	0	0	1	0	0	0	0	pass
status	0	0	0	1	0	0	0	1	pass
status	0	0	0	1	0	0	1	0	pass
status	0	0	0	1	0	0	1	1	pass
status	0	0	0	1	0	1	0	0	pass
status	0	0	0	1	0	1	0	1	blocked
status	0	0	0	1	0	1	1	0	needs_attention
status	0	0	0	1	0	1	1	1	blocked
status	0	0	0	1	1	0	0	0	pass
status	0	0	0	1	1	0	0	1	pass
status	0	0	0	1	1	0	1	0	pass
status	0	0	0	1	1	0	1	1	pass
status	0	0	0	1	1	1	0	0	pass
status	0	0	0	1	1	1	0	1	blocked
status	0	0	0	1	1	1	1	0	needs_attention
status	0	0	0	1	1	1	1	1	blocked
status	0	0	1	0	0	0	0	0	pass
status	0	0	1	0	0	0	0	1	pass
status	0	0	1	0	0	0	1	0	pass
status	0	0	1	0	0	0	1	1	pass
status	0	0	1	0	0	1	0	0	pass
status	0	0	1	0	0	1	0	1	blocked
status	0	0	1	0	0	1	1	0	needs_attention
status	0	0	1	0	0	1	1	1	blocked
status	0	0	1	0	1	0	0	0	blocked
status	0	0	1	0	1	0	0	1	blocked
status	0	0	1	0	1	0	1	0	blocked
status	0	0	1	0	1	0	1	1	blocked
status	0	0	1	0	1	1	0	0	blocked
status	0	0	1	0	1	1	0	1	blocked
status	0	0	1	0	1	1	1	0	blocked
status	0	0	1	0	1	1	1	1	blocked
status	0	0	1	1	0	0	0	0	needs_attention
status	0	0	1	1	0	0	0	1	needs_attention
status	0	0	1	1	0	0	1	0	needs_attention
status	0	0	1	1	0	0	1	1	needs_attention
status	0	0	1	1	0	1	0	0	needs_attention
status	0	0	1	1	0	1	0	1	blocked
status	0	0	1	1	0	1	1	0	needs_attention
status	0	0	1	1	0	1	1	1	blocked
status	0	0	1	1	1	0	0	0	blocked
status	0	0	1	1	1	0	0	1	blocked
status	0	0	1	1	1	0	1	0	blocked
status	0	0	1	1	1	0	1	1	blocked
status	0	0	1	1	1	1	0	0	blocked
status	0	0	1	1	1	1	0	1	blocked
status	0	0	1	1	1	1	1	0	blocked
status	0	0	1	1	1	1	1	1	blocked
status	0	1	0	0	0	0	0	0	blocked
status	0	1	0	0	0	0	0	1	blocked
status	0	1	0	0	0	0	1	0	blocked
status	0	1	0	0	0	0	1	1	blocked
status	0	1	0	0	0	1	0	0	blocked
status	0	1	0	0	0	1	0	1	blocked
status	0	1	0	0	0	1	1	0	blocked
status	0	1	0	0	0	1	1	1	blocked
status	0	1	0	0	1	0	0	0	blocked
status	0	1	0	0	1	0	0	1	blocked
status	0	1	0	0	1	0	1	0	blocked
status	0	1	0	0	1	0	1	1	blocked
status	0	1	0	0	1	1	0	0	blocked
status	0	1	0	0	1	1	0	1	blocked
status	0	1	0	0	1	1	1	0	blocked
status	0	1	0	0	1	1	1	1	blocked
status	0	1	0	1	0	0	0	0	blocked
status	0	1	0	1	0	0	0	1	blocked
status	0	1	0	1	0	0	1	0	blocked
status	0	1	0	1	0	0	1	1	blocked
status	0	1	0	1	0	1	0	0	blocked
status	0	1	0	1	0	1	0	1	blocked
status	0	1	0	1	0	1	1	0	blocked
status	0	1	0	1	0	1	1	1	blocked
status	0	1	0	1	1	0	0	0	blocked
status	0	1	0	1	1	0	0	1	blocked
status	0	1	0	1	1	0	1	0	blocked
status	0	1	0	1	1	0	1	1	blocked
status	0	1	0	1	1	1	0	0	blocked
status	0	1	0	1	1	1	0	1	blocked
status	0	1	0	1	1	1	1	0	blocked
status	0	1	0	1	1	1	1	1	blocked
status	0	1	1	0	0	0	0	0	blocked
status	0	1	1	0	0	0	0	1	blocked
status	0	1	1	0	0	0	1	0	blocked
status	0	1	1	0	0	0	1	1	blocked
status	0	1	1	0	0	1	0	0	blocked
status	0	1	1	0	0	1	0	1	blocked
status	0	1	1	0	0	1	1	0	blocked
status	0	1	1	0	0	1	1	1	blocked
status	0	1	1	0	1	0	0	0	blocked
status	0	1	1	0	1	0	0	1	blocked
status	0	1	1	0	1	0	1	0	blocked
status	0	1	1	0	1	0	1	1	blocked
status	0	1	1	0	1	1	0	0	blocked
status	0	1	1	0	1	1	0	1	blocked
status	0	1	1	0	1	1	1	0	blocked
status	0	1	1	0	1	1	1	1	blocked
status	0	1	1	1	0	0	0	0	blocked
status	0	1	1	1	0	0	0	1	blocked
status	0	1	1	1	0	0	1	0	blocked
status	0	1	1	1	0	0	1	1	blocked
status	0	1	1	1	0	1	0	0	blocked
status	0	1	1	1	0	1	0	1	blocked
status	0	1	1	1	0	1	1	0	blocked
status	0	1	1	1	0	1	1	1	blocked
status	0	1	1	1	1	0	0	0	blocked
status	0	1	1	1	1	0	0	1	blocked
status	0	1	1	1	1	0	1	0	blocked
status	0	1	1	1	1	0	1	1	blocked
status	0	1	1	1	1	1	0	0	blocked
status	0	1	1	1	1	1	0	1	blocked
status	0	1	1	1	1	1	1	0	blocked
status	0	1	1	1	1	1	1	1	blocked
status	1	0	0	0	0	0	0	0	blocked
status	1	0	0	0	0	0	0	1	blocked
status	1	0	0	0	0	0	1	0	blocked
status	1	0	0	0	0	0	1	1	blocked
status	1	0	0	0	0	1	0	0	blocked
status	1	0	0	0	0	1	0	1	blocked
status	1	0	0	0	0	1	1	0	blocked
status	1	0	0	0	0	1	1	1	blocked
status	1	0	0	0	1	0	0	0	blocked
status	1	0	0	0	1	0	0	1	blocked
status	1	0	0	0	1	0	1	0	blocked
status	1	0	0	0	1	0	1	1	blocked
status	1	0	0	0	1	1	0	0	blocked
status	1	0	0	0	1	1	0	1	blocked
status	1	0	0	0	1	1	1	0	blocked
status	1	0	0	0	1	1	1	1	blocked
status	1	0	0	1	0	0	0	0	blocked
status	1	0	0	1	0	0	0	1	blocked
status	1	0	0	1	0	0	1	0	blocked
status	1	0	0	1	0	0	1	1	blocked
status	1	0	0	1	0	1	0	0	blocked
status	1	0	0	1	0	1	0	1	blocked
status	1	0	0	1	0	1	1	0	blocked
status	1	0	0	1	0	1	1	1	blocked
status	1	0	0	1	1	0	0	0	blocked
status	1	0	0	1	1	0	0	1	blocked
status	1	0	0	1	1	0	1	0	blocked
status	1	0	0	1	1	0	1	1	blocked
status	1	0	0	1	1	1	0	0	blocked
status	1	0	0	1	1	1	0	1	blocked
status	1	0	0	1	1	1	1	0	blocked
status	1	0	0	1	1	1	1	1	blocked
status	1	0	1	0	0	0	0	0	blocked
status	1	0	1	0	0	0	0	1	blocked
status	1	0	1	0	0	0	1	0	blocked
status	1	0	1	0	0	0	1	1	blocked
status	1	0	1	0	0	1	0	0	blocked
status	1	0	1	0	0	1	0	1	blocked
status	1	0	1	0	0	1	1	0	blocked
status	1	0	1	0	0	1	1	1	blocked
status	1	0	1	0	1	0	0	0	blocked
status	1	0	1	0	1	0	0	1	blocked
status	1	0	1	0	1	0	1	0	blocked
status	1	0	1	0	1	0	1	1	blocked
status	1	0	1	0	1	1	0	0	blocked
status	1	0	1	0	1	1	0	1	blocked
status	1	0	1	0	1	1	1	0	blocked
status	1	0	1	0	1	1	1	1	blocked
status	1	0	1	1	0	0	0	0	blocked
status	1	0	1	1	0	0	0	1	blocked
status	1	0	1	1	0	0	1	0	blocked
status	1	0	1	1	0	0	1	1	blocked
status	1	0	1	1	0	1	0	0	blocked
status	1	0	1	1	0	1	0	1	blocked
status	1	0	1	1	0	1	1	0	blocked
status	1	0	1	1	0	1	1	1	blocked
status	1	0	1	1	1	0	0	0	blocked
status	1	0	1	1	1	0	0	1	blocked
status	1	0	1	1	1	0	1	0	blocked
status	1	0	1	1	1	0	1	1	blocked
status	1	0	1	1	1	1	0	0	blocked
status	1	0	1	1	1	1	0	1	blocked
status	1	0	1	1	1	1	1	0	blocked
status	1	0	1	1	1	1	1	1	blocked
status	1	1	0	0	0	0	0	0	blocked
status	1	1	0	0	0	0	0	1	blocked
status	1	1	0	0	0	0	1	0	blocked
status	1	1	0	0	0	0	1	1	blocked
status	1	1	0	0	0	1	0	0	blocked
status	1	1	0	0	0	1	0	1	blocked
status	1	1	0	0	0	1	1	0	blocked
status	1	1	0	0	0	1	1	1	blocked
status	1	1	0	0	1	0	0	0	blocked
status	1	1	0	0	1	0	0	1	blocked
status	1	1	0	0	1	0	1	0	blocked
status	1	1	0	0	1	0	1	1	blocked
status	1	1	0	0	1	1	0	0	blocked
status	1	1	0	0	1	1	0	1	blocked
status	1	1	0	0	1	1	1	0	blocked
status	1	1	0	0	1	1	1	1	blocked
status	1	1	0	1	0	0	0	0	blocked
status	1	1	0	1	0	0	0	1	blocked
status	1	1	0	1	0	0	1	0	blocked
status	1	1	0	1	0	0	1	1	blocked
status	1	1	0	1	0	1	0	0	blocked
status	1	1	0	1	0	1	0	1	blocked
status	1	1	0	1	0	1	1	0	blocked
status	1	1	0	1	0	1	1	1	blocked
status	1	1	0	1	1	0	0	0	blocked
status	1	1	0	1	1	0	0	1	blocked
status	1	1	0	1	1	0	1	0	blocked
status	1	1	0	1	1	0	1	1	blocked
status	1	1	0	1	1	1	0	0	blocked
status	1	1	0	1	1	1	0	1	blocked
status	1	1	0	1	1	1	1	0	blocked
status	1	1	0	1	1	1	1	1	blocked
status	1	1	1	0	0	0	0	0	blocked
status	1	1	1	0	0	0	0	1	blocked
status	1	1	1	0	0	0	1	0	blocked
status	1	1	1	0	0	0	1	1	blocked
status	1	1	1	0	0	1	0	0	blocked
status	1	1	1	0	0	1	0	1	blocked
status	1	1	1	0	0	1	1	0	blocked
status	1	1	1	0	0	1	1	1	blocked
status	1	1	1	0	1	0	0	0	blocked
status	1	1	1	0	1	0	0	1	blocked
status	1	1	1	0	1	0	1	0	blocked
status	1	1	1	0	1	0	1	1	blocked
status	1	1	1	0	1	1	0	0	blocked
status	1	1	1	0	1	1	0	1	blocked
status	1	1	1	0	1	1	1	0	blocked
status	1	1	1	0	1	1	1	1	blocked
status	1	1	1	1	0	0	0	0	blocked
status	1	1	1	1	0	0	0	1	blocked
status	1	1	1	1	0	0	1	0	blocked
status	1	1	1	1	0	0	1	1	blocked
status	1	1	1	1	0	1	0	0	blocked
status	1	1	1	1	0	1	0	1	blocked
status	1	1	1	1	0	1	1	0	blocked
status	1	1	1	1	0	1	1	1	blocked
status	1	1	1	1	1	0	0	0	blocked
status	1	1	1	1	1	0	0	1	blocked
status	1	1	1	1	1	0	1	0	blocked
status	1	1	1	1	1	0	1	1	blocked
status	1	1	1	1	1	1	0	0	blocked
status	1	1	1	1	1	1	0	1	blocked
status	1	1	1	1	1	1	1	0	blocked
status	1	1	1	1	1	1	1	1	blocked
held	before	counts	held
held	0	0	0
held	0	1	1
held	1	0	1
held	1	1	1
heard	judged	some_model	other_model	other_verdict	by_rule	names_model	same_model	same_verdict	heard
heard	0	0	0	0	0	0	0	0	1	0	0	0
heard	0	0	0	0	0	0	0	1	1	0	0	0
heard	0	0	0	0	0	0	1	0	1	0	0	0
heard	0	0	0	0	0	0	1	1	1	0	0	0
heard	0	0	0	0	0	1	0	0	1	1	0	0
heard	0	0	0	0	0	1	0	1	1	1	0	0
heard	0	0	0	0	0	1	1	0	1	1	0	0
heard	0	0	0	0	0	1	1	1	1	1	0	0
heard	0	0	0	0	1	0	0	0	0	0	0	0
heard	0	0	0	0	1	0	0	1	0	0	0	0
heard	0	0	0	0	1	0	1	0	0	0	0	0
heard	0	0	0	0	1	0	1	1	0	0	0	0
heard	0	0	0	0	1	1	0	0	0	0	0	0
heard	0	0	0	0	1	1	0	1	0	0	0	0
heard	0	0	0	0	1	1	1	0	0	0	0	0
heard	0	0	0	0	1	1	1	1	0	0	0	0
heard	0	0	0	1	0	0	0	0	1	0	0	0
heard	0	0	0	1	0	0	0	1	1	0	0	0
heard	0	0	0	1	0	0	1	0	1	0	0	0
heard	0	0	0	1	0	0	1	1	1	0	0	0
heard	0	0	0	1	0	1	0	0	1	1	0	0
heard	0	0	0	1	0	1	0	1	1	1	0	0
heard	0	0	0	1	0	1	1	0	1	1	0	0
heard	0	0	0	1	0	1	1	1	1	1	0	0
heard	0	0	0	1	1	0	0	0	0	0	0	0
heard	0	0	0	1	1	0	0	1	0	0	0	0
heard	0	0	0	1	1	0	1	0	0	0	0	0
heard	0	0	0	1	1	0	1	1	0	0	0	0
heard	0	0	0	1	1	1	0	0	0	0	0	0
heard	0	0	0	1	1	1	0	1	0	0	0	0
heard	0	0	0	1	1	1	1	0	0	0	0	0
heard	0	0	0	1	1	1	1	1	0	0	0	0
heard	0	0	1	0	0	0	0	0	1	0	0	0
heard	0	0	1	0	0	0	0	1	1	0	0	0
heard	0	0	1	0	0	0	1	0	1	0	0	0
heard	0	0	1	0	0	0	1	1	1	0	0	0
heard	0	0	1	0	0	1	0	0	1	1	0	0
heard	0	0	1	0	0	1	0	1	1	1	0	0
heard	0	0	1	0	0	1	1	0	1	1	0	0
heard	0	0	1	0	0	1	1	1	1	1	0	0
heard	0	0	1	0	1	0	0	0	0	0	0	0
heard	0	0	1	0	1	0	0	1	0	0	0	0
heard	0	0	1	0	1	0	1	0	0	0	0	0
heard	0	0	1	0	1	0	1	1	0	0	0	0
heard	0	0	1	0	1	1	0	0	0	0	0	0
heard	0	0	1	0	1	1	0	1	0	0	0	0
heard	0	0	1	0	1	1	1	0	0	0	0	0
heard	0	0	1	0	1	1	1	1	0	0	0	0
heard	0	0	1	1	0	0	0	0	1	0	0	0
heard	0	0	1	1	0	0	0	1	1	0	0	0
heard	0	0	1	1	0	0	1	0	1	0	0	0
heard	0	0	1	1	0	0	1	1	1	0	0	0
heard	0	0	1	1	0	1	0	0	1	1	0	0
heard	0	0	1	1	0	1	0	1	1	1	0	0
heard	0	0	1	1	0	1	1	0	1	1	0	0
heard	0	0	1	1	0	1	1	1	1	1	0	0
heard	0	0	1	1	1	0	0	0	0	0	0	0
heard	0	0	1	1	1	0	0	1	0	0	0	0
heard	0	0	1	1	1	0	1	0	0	0	0	0
heard	0	0	1	1	1	0	1	1	0	0	0	0
heard	0	0	1	1	1	1	0	0	0	0	0	0
heard	0	0	1	1	1	1	0	1	0	0	0	0
heard	0	0	1	1	1	1	1	0	0	0	0	0
heard	0	0	1	1	1	1	1	1	0	0	0	0
heard	0	1	0	0	0	0	0	0	1	1	0	0
heard	0	1	0	0	0	0	0	1	1	1	0	0
heard	0	1	0	0	0	0	1	0	1	1	0	0
heard	0	1	0	0	0	0	1	1	1	1	0	0
heard	0	1	0	0	0	1	0	0	1	1	1	1
heard	0	1	0	0	0	1	0	1	1	1	1	0
heard	0	1	0	0	0	1	1	0	1	1	0	1
heard	0	1	0	0	0	1	1	1	1	1	0	0
heard	0	1	0	0	1	0	0	0	1	1	0	0
heard	0	1	0	0	1	0	0	1	1	1	0	0
heard	0	1	0	0	1	0	1	0	1	1	0	0
heard	0	1	0	0	1	0	1	1	1	1	0	0
heard	0	1	0	0	1	1	0	0	1	1	0	0
heard	0	1	0	0	1	1	0	1	1	1	0	0
heard	0	1	0	0	1	1	1	0	1	1	0	0
heard	0	1	0	0	1	1	1	1	1	1	0	0
heard	0	1	0	1	0	0	0	0	1	1	0	1
heard	0	1	0	1	0	0	0	1	1	1	0	1
heard	0	1	0	1	0	0	1	0	1	1	0	1
heard	0	1	0	1	0	0	1	1	1	1	0	1
heard	0	1	0	1	0	1	0	0	1	1	1	1
heard	0	1	0	1	0	1	0	1	1	1	1	1
heard	0	1	0	1	0	1	1	0	1	1	0	1
heard	0	1	0	1	0	1	1	1	1	1	0	1
heard	0	1	0	1	1	0	0	0	1	1	0	1
heard	0	1	0	1	1	0	0	1	1	1	0	1
heard	0	1	0	1	1	0	1	0	1	1	0	1
heard	0	1	0	1	1	0	1	1	1	1	0	1
heard	0	1	0	1	1	1	0	0	1	1	0	1
heard	0	1	0	1	1	1	0	1	1	1	0	1
heard	0	1	0	1	1	1	1	0	1	1	0	1
heard	0	1	0	1	1	1	1	1	1	1	0	1
heard	0	1	1	0	0	0	0	0	1	1	1	0
heard	0	1	1	0	0	0	0	1	1	1	1	0
heard	0	1	1	0	0	0	1	0	1	1	1	0
heard	0	1	1	0	0	0	1	1	1	1	1	0
heard	0	1	1	0	0	1	0	0	1	1	1	1
heard	0	1	1	0	0	1	0	1	1	1	1	0
heard	0	1	1	0	0	1	1	0	1	1	1	1
heard	0	1	1	0	0	1	1	1	1	1	1	0
heard	0	1	1	0	1	0	0	0	1	1	1	0
heard	0	1	1	0	1	0	0	1	1	1	1	0
heard	0	1	1	0	1	0	1	0	1	1	1	0
heard	0	1	1	0	1	0	1	1	1	1	1	0
heard	0	1	1	0	1	1	0	0	1	1	1	0
heard	0	1	1	0	1	1	0	1	1	1	1	0
heard	0	1	1	0	1	1	1	0	1	1	1	0
heard	0	1	1	0	1	1	1	1	1	1	1	0
heard	0	1	1	1	0	0	0	0	1	1	1	1
heard	0	1	1	1	0	0	0	1	1	1	1	1
heard	0	1	1	1	0	0	1	0	1	1	1	1
heard	0	1	1	1	0	0	1	1	1	1	1	1
heard	0	1	1	1	0	1	0	0	1	1	1	1
heard	0	1	1	1	0	1	0	1	1	1	1	1
heard	0	1	1	1	0	1	1	0	1	1	1	1
heard	0	1	1	1	0	1	1	1	1	1	1	1
heard	0	1	1	1	1	0	0	0	1	1	1	1
heard	0	1	1	1	1	0	0	1	1	1	1	1
heard	0	1	1	1	1	0	1	0	1	1	1	1
heard	0	1	1	1	1	0	1	1	1	1	1	1
heard	0	1	1	1	1	1	0	0	1	1	1	1
heard	0	1	1	1	1	1	0	1	1	1	1	1
heard	0	1	1	1	1	1	1	0	1	1	1	1
heard	0	1	1	1	1	1	1	1	1	1	1	1
heard	1	0	0	0	0	0	0	0	1	0	0	0
heard	1	0	0	0	0	0	0	1	1	0	0	0
heard	1	0	0	0	0	0	1	0	1	0	0	0
heard	1	0	0	0	0	0	1	1	1	0	0	0
heard	1	0	0	0	0	1	0	0	1	1	0	0
heard	1	0	0	0	0	1	0	1	1	1	0	0
heard	1	0	0	0	0	1	1	0	1	1	0	0
heard	1	0	0	0	0	1	1	1	1	1	0	0
heard	1	0	0	0	1	0	0	0	1	0	0	0
heard	1	0	0	0	1	0	0	1	1	0	0	0
heard	1	0	0	0	1	0	1	0	1	0	0	0
heard	1	0	0	0	1	0	1	1	1	0	0	0
heard	1	0	0	0	1	1	0	0	1	0	0	0
heard	1	0	0	0	1	1	0	1	1	0	0	0
heard	1	0	0	0	1	1	1	0	1	0	0	0
heard	1	0	0	0	1	1	1	1	1	0	0	0
heard	1	0	0	1	0	0	0	0	1	0	0	0
heard	1	0	0	1	0	0	0	1	1	0	0	0
heard	1	0	0	1	0	0	1	0	1	0	0	0
heard	1	0	0	1	0	0	1	1	1	0	0	0
heard	1	0	0	1	0	1	0	0	1	1	0	0
heard	1	0	0	1	0	1	0	1	1	1	0	0
heard	1	0	0	1	0	1	1	0	1	1	0	0
heard	1	0	0	1	0	1	1	1	1	1	0	0
heard	1	0	0	1	1	0	0	0	1	0	0	0
heard	1	0	0	1	1	0	0	1	1	0	0	0
heard	1	0	0	1	1	0	1	0	1	0	0	0
heard	1	0	0	1	1	0	1	1	1	0	0	0
heard	1	0	0	1	1	1	0	0	1	0	0	0
heard	1	0	0	1	1	1	0	1	1	0	0	0
heard	1	0	0	1	1	1	1	0	1	0	0	0
heard	1	0	0	1	1	1	1	1	1	0	0	0
heard	1	0	1	0	0	0	0	0	1	0	0	0
heard	1	0	1	0	0	0	0	1	1	0	0	0
heard	1	0	1	0	0	0	1	0	1	0	0	0
heard	1	0	1	0	0	0	1	1	1	0	0	0
heard	1	0	1	0	0	1	0	0	1	1	0	0
heard	1	0	1	0	0	1	0	1	1	1	0	0
heard	1	0	1	0	0	1	1	0	1	1	0	0
heard	1	0	1	0	0	1	1	1	1	1	0	0
heard	1	0	1	0	1	0	0	0	1	0	0	0
heard	1	0	1	0	1	0	0	1	1	0	0	0
heard	1	0	1	0	1	0	1	0	1	0	0	0
heard	1	0	1	0	1	0	1	1	1	0	0	0
heard	1	0	1	0	1	1	0	0	1	0	0	0
heard	1	0	1	0	1	1	0	1	1	0	0	0
heard	1	0	1	0	1	1	1	0	1	0	0	0
heard	1	0	1	0	1	1	1	1	1	0	0	0
heard	1	0	1	1	0	0	0	0	1	0	0	0
heard	1	0	1	1	0	0	0	1	1	0	0	0
heard	1	0	1	1	0	0	1	0	1	0	0	0
heard	1	0	1	1	0	0	1	1	1	0	0	0
heard	1	0	1	1	0	1	0	0	1	1	0	0
heard	1	0	1	1	0	1	0	1	1	1	0	0
heard	1	0	1	1	0	1	1	0	1	1	0	0
heard	1	0	1	1	0	1	1	1	1	1	0	0
heard	1	0	1	1	1	0	0	0	1	0	0	0
heard	1	0	1	1	1	0	0	1	1	0	0	0
heard	1	0	1	1	1	0	1	0	1	0	0	0
heard	1	0	1	1	1	0	1	1	1	0	0	0
heard	1	0	1	1	1	1	0	0	1	0	0	0
heard	1	0	1	1	1	1	0	1	1	0	0	0
heard	1	0	1	1	1	1	1	0	1	0	0	0
heard	1	0	1	1	1	1	1	1	1	0	0	0
heard	1	1	0	0	0	0	0	0	1	1	0	0
heard	1	1	0	0	0	0	0	1	1	1	0	0
heard	1	1	0	0	0	0	1	0	1	1	0	0
heard	1	1	0	0	0	0	1	1	1	1	0	0
heard	1	1	0	0	0	1	0	0	1	1	1	1
heard	1	1	0	0	0	1	0	1	1	1	1	0
heard	1	1	0	0	0	1	1	0	1	1	0	1
heard	1	1	0	0	0	1	1	1	1	1	0	0
heard	1	1	0	0	1	0	0	0	1	1	0	0
heard	1	1	0	0	1	0	0	1	1	1	0	0
heard	1	1	0	0	1	0	1	0	1	1	0	0
heard	1	1	0	0	1	0	1	1	1	1	0	0
heard	1	1	0	0	1	1	0	0	1	1	0	0
heard	1	1	0	0	1	1	0	1	1	1	0	0
heard	1	1	0	0	1	1	1	0	1	1	0	0
heard	1	1	0	0	1	1	1	1	1	1	0	0
heard	1	1	0	1	0	0	0	0	1	1	0	1
heard	1	1	0	1	0	0	0	1	1	1	0	1
heard	1	1	0	1	0	0	1	0	1	1	0	1
heard	1	1	0	1	0	0	1	1	1	1	0	1
heard	1	1	0	1	0	1	0	0	1	1	1	1
heard	1	1	0	1	0	1	0	1	1	1	1	1
heard	1	1	0	1	0	1	1	0	1	1	0	1
heard	1	1	0	1	0	1	1	1	1	1	0	1
heard	1	1	0	1	1	0	0	0	1	1	0	1
heard	1	1	0	1	1	0	0	1	1	1	0	1
heard	1	1	0	1	1	0	1	0	1	1	0	1
heard	1	1	0	1	1	0	1	1	1	1	0	1
heard	1	1	0	1	1	1	0	0	1	1	0	1
heard	1	1	0	1	1	1	0	1	1	1	0	1
heard	1	1	0	1	1	1	1	0	1	1	0	1
heard	1	1	0	1	1	1	1	1	1	1	0	1
heard	1	1	1	0	0	0	0	0	1	1	1	0
heard	1	1	1	0	0	0	0	1	1	1	1	0
heard	1	1	1	0	0	0	1	0	1	1	1	0
heard	1	1	1	0	0	0	1	1	1	1	1	0
heard	1	1	1	0	0	1	0	0	1	1	1	1
heard	1	1	1	0	0	1	0	1	1	1	1	0
heard	1	1	1	0	0	1	1	0	1	1	1	1
heard	1	1	1	0	0	1	1	1	1	1	1	0
heard	1	1	1	0	1	0	0	0	1	1	1	0
heard	1	1	1	0	1	0	0	1	1	1	1	0
heard	1	1	1	0	1	0	1	0	1	1	1	0
heard	1	1	1	0	1	0	1	1	1	1	1	0
heard	1	1	1	0	1	1	0	0	1	1	1	0
heard	1	1	1	0	1	1	0	1	1	1	1	0
heard	1	1	1	0	1	1	1	0	1	1	1	0
heard	1	1	1	0	1	1	1	1	1	1	1	0
heard	1	1	1	1	0	0	0	0	1	1	1	1
heard	1	1	1	1	0	0	0	1	1	1	1	1
heard	1	1	1	1	0	0	1	0	1	1	1	1
heard	1	1	1	1	0	0	1	1	1	1	1	1
heard	1	1	1	1	0	1	0	0	1	1	1	1
heard	1	1	1	1	0	1	0	1	1	1	1	1
heard	1	1	1	1	0	1	1	0	1	1	1	1
heard	1	1	1	1	0	1	1	1	1	1	1	1
heard	1	1	1	1	1	0	0	0	1	1	1	1
heard	1	1	1	1	1	0	0	1	1	1	1	1
heard	1	1	1	1	1	0	1	0	1	1	1	1
heard	1	1	1	1	1	0	1	1	1	1	1	1
heard	1	1	1	1	1	1	0	0	1	1	1	1
heard	1	1	1	1	1	1	0	1	1	1	1	1
heard	1	1	1	1	1	1	1	0	1	1	1	1
heard	1	1	1	1	1	1	1	1	1	1	1	1
`;
