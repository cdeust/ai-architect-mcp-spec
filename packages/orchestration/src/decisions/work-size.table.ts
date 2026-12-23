// Written by rattle/work_size, a proved program. Do not edit: CI proves it, runs it and compares.
export const WORK_SIZE_TABLE = `held	before	counts	held
held	0	0	0
held	0	1	1
held	1	0	1
held	1	1	1
verdicts	capped	exceeds	automatic	verdicts
verdicts	0	0	0	all
verdicts	0	0	1	all
verdicts	0	1	0	all
verdicts	0	1	1	all
verdicts	1	0	0	all
verdicts	1	0	1	all
verdicts	1	1	0	asked
verdicts	1	1	1	refused
group	opened	holds_claim	within_action	within_twice	group
group	0	0	0	0	begins
group	0	0	0	1	begins
group	0	0	1	0	begins
group	0	0	1	1	begins
group	0	1	0	0	begins
group	0	1	0	1	begins
group	0	1	1	0	begins
group	0	1	1	1	begins
group	1	0	0	0	begins
group	1	0	0	1	joins
group	1	0	1	0	joins
group	1	0	1	1	joins
group	1	1	0	0	begins
group	1	1	0	1	begins
group	1	1	1	0	begins
group	1	1	1	1	begins
clarification	asked	proceeds	below_minimum	clarification
clarification	0	0	0	ask
clarification	0	0	1	question
clarification	0	1	0	ask
clarification	0	1	1	question
clarification	1	0	0	question
clarification	1	0	1	question
clarification	1	1	0	proceed
clarification	1	1	1	proceed
drive	moves_nothing	terminal	at_cap	drive
drive	0	0	0	goes_on
drive	0	0	1	stopped
drive	0	1	0	ended
drive	0	1	1	ended
drive	1	0	0	stopped
drive	1	0	1	stopped
drive	1	1	0	stopped
drive	1	1	1	stopped
`;
