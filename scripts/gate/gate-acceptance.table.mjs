// Written by rattle/gate_acceptance, a proved program. Do not edit: CI proves it, runs it and compares.
export const GATE_ACCEPTANCE_TABLE = `held	before	counts	held
held	0	0	0
held	0	1	1
held	1	0	1
held	1	1	1
touches	begins_by_last	ends_from_first	touches
touches	0	0	0
touches	0	1	0
touches	1	0	0
touches	1	1	1
accounted_for	killed	timed_out	not_loaded	not_compiled	ignored	called_equivalent	accounted_for
accounted_for	0	0	0	0	0	0	0
accounted_for	0	0	0	0	0	1	0
accounted_for	0	0	0	0	1	0	0
accounted_for	0	0	0	0	1	1	1
accounted_for	0	0	0	1	0	0	1
accounted_for	0	0	0	1	0	1	1
accounted_for	0	0	0	1	1	0	1
accounted_for	0	0	0	1	1	1	1
accounted_for	0	0	1	0	0	0	1
accounted_for	0	0	1	0	0	1	1
accounted_for	0	0	1	0	1	0	1
accounted_for	0	0	1	0	1	1	1
accounted_for	0	0	1	1	0	0	1
accounted_for	0	0	1	1	0	1	1
accounted_for	0	0	1	1	1	0	1
accounted_for	0	0	1	1	1	1	1
accounted_for	0	1	0	0	0	0	1
accounted_for	0	1	0	0	0	1	1
accounted_for	0	1	0	0	1	0	1
accounted_for	0	1	0	0	1	1	1
accounted_for	0	1	0	1	0	0	1
accounted_for	0	1	0	1	0	1	1
accounted_for	0	1	0	1	1	0	1
accounted_for	0	1	0	1	1	1	1
accounted_for	0	1	1	0	0	0	1
accounted_for	0	1	1	0	0	1	1
accounted_for	0	1	1	0	1	0	1
accounted_for	0	1	1	0	1	1	1
accounted_for	0	1	1	1	0	0	1
accounted_for	0	1	1	1	0	1	1
accounted_for	0	1	1	1	1	0	1
accounted_for	0	1	1	1	1	1	1
accounted_for	1	0	0	0	0	0	1
accounted_for	1	0	0	0	0	1	1
accounted_for	1	0	0	0	1	0	1
accounted_for	1	0	0	0	1	1	1
accounted_for	1	0	0	1	0	0	1
accounted_for	1	0	0	1	0	1	1
accounted_for	1	0	0	1	1	0	1
accounted_for	1	0	0	1	1	1	1
accounted_for	1	0	1	0	0	0	1
accounted_for	1	0	1	0	0	1	1
accounted_for	1	0	1	0	1	0	1
accounted_for	1	0	1	0	1	1	1
accounted_for	1	0	1	1	0	0	1
accounted_for	1	0	1	1	0	1	1
accounted_for	1	0	1	1	1	0	1
accounted_for	1	0	1	1	1	1	1
accounted_for	1	1	0	0	0	0	1
accounted_for	1	1	0	0	0	1	1
accounted_for	1	1	0	0	1	0	1
accounted_for	1	1	0	0	1	1	1
accounted_for	1	1	0	1	0	0	1
accounted_for	1	1	0	1	0	1	1
accounted_for	1	1	0	1	1	0	1
accounted_for	1	1	0	1	1	1	1
accounted_for	1	1	1	0	0	0	1
accounted_for	1	1	1	0	0	1	1
accounted_for	1	1	1	0	1	0	1
accounted_for	1	1	1	0	1	1	1
accounted_for	1	1	1	1	0	0	1
accounted_for	1	1	1	1	0	1	1
accounted_for	1	1	1	1	1	0	1
accounted_for	1	1	1	1	1	1	1
mutant	on_changed_line	start_in_text	end_in_text	begins_by_end	accounted_for	mutant
mutant	0	0	0	0	0	elsewhere
mutant	0	0	0	0	1	elsewhere
mutant	0	0	0	1	0	elsewhere
mutant	0	0	0	1	1	elsewhere
mutant	0	0	1	0	0	elsewhere
mutant	0	0	1	0	1	elsewhere
mutant	0	0	1	1	0	elsewhere
mutant	0	0	1	1	1	elsewhere
mutant	0	1	0	0	0	elsewhere
mutant	0	1	0	0	1	elsewhere
mutant	0	1	0	1	0	elsewhere
mutant	0	1	0	1	1	elsewhere
mutant	0	1	1	0	0	elsewhere
mutant	0	1	1	0	1	elsewhere
mutant	0	1	1	1	0	elsewhere
mutant	0	1	1	1	1	elsewhere
mutant	1	0	0	0	0	no_place
mutant	1	0	0	0	1	no_place
mutant	1	0	0	1	0	no_place
mutant	1	0	0	1	1	no_place
mutant	1	0	1	0	0	no_place
mutant	1	0	1	0	1	no_place
mutant	1	0	1	1	0	no_place
mutant	1	0	1	1	1	no_place
mutant	1	1	0	0	0	no_place
mutant	1	1	0	0	1	no_place
mutant	1	1	0	1	0	no_place
mutant	1	1	0	1	1	no_place
mutant	1	1	1	0	0	no_place
mutant	1	1	1	0	1	no_place
mutant	1	1	1	1	0	undetected
mutant	1	1	1	1	1	passed
gate	elsewhere	no_place	another_list	mutation_off	undetected	gate
gate	0	0	0	0	0	accepted
gate	0	0	0	0	1	undetected
gate	0	0	0	1	0	mutation_off
gate	0	0	0	1	1	mutation_off
gate	0	0	1	0	0	another_list
gate	0	0	1	0	1	another_list
gate	0	0	1	1	0	another_list
gate	0	0	1	1	1	another_list
gate	0	1	0	0	0	no_place
gate	0	1	0	0	1	no_place
gate	0	1	0	1	0	no_place
gate	0	1	0	1	1	no_place
gate	0	1	1	0	0	no_place
gate	0	1	1	0	1	no_place
gate	0	1	1	1	0	no_place
gate	0	1	1	1	1	no_place
gate	1	0	0	0	0	elsewhere
gate	1	0	0	0	1	elsewhere
gate	1	0	0	1	0	elsewhere
gate	1	0	0	1	1	elsewhere
gate	1	0	1	0	0	elsewhere
gate	1	0	1	0	1	elsewhere
gate	1	0	1	1	0	elsewhere
gate	1	0	1	1	1	elsewhere
gate	1	1	0	0	0	elsewhere
gate	1	1	0	0	1	elsewhere
gate	1	1	0	1	0	elsewhere
gate	1	1	0	1	1	elsewhere
gate	1	1	1	0	0	elsewhere
gate	1	1	1	0	1	elsewhere
gate	1	1	1	1	0	elsewhere
gate	1	1	1	1	1	elsewhere
`;
