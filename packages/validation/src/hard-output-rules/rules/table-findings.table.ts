// Written by rattle/table_findings, a proved program. Do not edit: CI proves it, runs it and compares.
export const TABLE_FINDINGS_TABLE = `held	before	counts	held
held	0	0	0
held	0	1	1
held	1	0	1
held	1	1	1
run	any	alone	adjacent	run
run	0	0	0	nothing
run	0	0	1	nothing
run	0	1	0	nothing
run	0	1	1	nothing
run	1	0	0	ends
run	1	0	1	both
run	1	1	0	one
run	1	1	1	one
mitigation	has_column	answered	mitigation
mitigation	0	0	complete
mitigation	0	1	complete
mitigation	1	0	missing
mitigation	1	1	complete
traceability	has_requirements	has_source	traceability
traceability	0	0	traced
traceability	0	1	traced
traceability	1	0	untraced
traceability	1	1	traced
present	opened	follows	present
present	0	0	begins
present	0	1	begins
present	1	0	begins
present	1	1	joins
`;
