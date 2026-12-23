// Written by rattle/lane_shares, a proved program. Do not edit: CI proves it, runs it and compares.
export const LANE_SHARES_TABLE = `held	before	counts	held
held	0	0	0
held	0	1	1
held	1	0	1
held	1	1	1
misplaced	listed	placed_before	span_elsewhere	misplaced
misplaced	0	0	0	1
misplaced	0	0	1	1
misplaced	0	1	0	1
misplaced	0	1	1	1
misplaced	1	0	0	0
misplaced	1	0	1	1
misplaced	1	1	0	1
misplaced	1	1	1	1
shares	no_lane	too_many_lanes	misplaced	left_out	shares
shares	0	0	0	0	whole
shares	0	0	0	1	left_out
shares	0	0	1	0	misplaced
shares	0	0	1	1	misplaced
shares	0	1	0	0	too_many_lanes
shares	0	1	0	1	too_many_lanes
shares	0	1	1	0	too_many_lanes
shares	0	1	1	1	too_many_lanes
shares	1	0	0	0	no_lane
shares	1	0	0	1	no_lane
shares	1	0	1	0	no_lane
shares	1	0	1	1	no_lane
shares	1	1	0	0	no_lane
shares	1	1	0	1	no_lane
shares	1	1	1	0	no_lane
shares	1	1	1	1	no_lane
`;
