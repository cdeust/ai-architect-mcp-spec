// Written by rattle/reply_pages, a proved program. Do not edit: CI proves it, runs it and compares.
export const REPLY_PAGES_TABLE = `reply	refusal	page_asked	served_whole	fits	reply
reply	0	0	0	0	page
reply	0	0	0	1	one
reply	0	0	1	0	one
reply	0	0	1	1	one
reply	0	1	0	0	page
reply	0	1	0	1	page
reply	0	1	1	0	page
reply	0	1	1	1	page
reply	1	0	0	0	one
reply	1	0	0	1	one
reply	1	0	1	0	one
reply	1	0	1	1	one
reply	1	1	0	0	one
reply	1	1	0	1	one
reply	1	1	1	0	one
reply	1	1	1	1	one
page	whole_number	inside	at_start	nothing	page
page	0	0	0	0	no_number
page	0	0	0	1	no_number
page	0	0	1	0	no_number
page	0	0	1	1	no_number
page	0	1	0	0	no_number
page	0	1	0	1	no_number
page	0	1	1	0	no_number
page	0	1	1	1	no_number
page	1	0	0	0	past_the_end
page	1	0	0	1	past_the_end
page	1	0	1	0	past_the_end
page	1	0	1	1	empty
page	1	1	0	0	page
page	1	1	0	1	page
page	1	1	1	0	page
page	1	1	1	1	page
next	holds_items	more_left	next
next	0	0	last
next	0	1	last
next	1	0	last
next	1	1	another
envelope	fits	is_file	is_batch	fits_bare	fits_with_one	envelope
envelope	0	0	0	0	0	action
envelope	0	0	0	0	1	action
envelope	0	0	0	1	0	action
envelope	0	0	0	1	1	action
envelope	0	0	1	0	0	action
envelope	0	0	1	0	1	action
envelope	0	0	1	1	0	prompts
envelope	0	0	1	1	1	later_prompts
envelope	0	1	0	0	0	content
envelope	0	1	0	0	1	content
envelope	0	1	0	1	0	content
envelope	0	1	0	1	1	content
envelope	0	1	1	0	0	content
envelope	0	1	1	0	1	content
envelope	0	1	1	1	0	content
envelope	0	1	1	1	1	content
envelope	1	0	0	0	0	nothing
envelope	1	0	0	0	1	nothing
envelope	1	0	0	1	0	nothing
envelope	1	0	0	1	1	nothing
envelope	1	0	1	0	0	nothing
envelope	1	0	1	0	1	nothing
envelope	1	0	1	1	0	nothing
envelope	1	0	1	1	1	nothing
envelope	1	1	0	0	0	nothing
envelope	1	1	0	0	1	nothing
envelope	1	1	0	1	0	nothing
envelope	1	1	0	1	1	nothing
envelope	1	1	1	0	0	nothing
envelope	1	1	1	0	1	nothing
envelope	1	1	1	1	0	nothing
envelope	1	1	1	1	1	nothing
count	between	fits	count
count	0	0	found
count	0	1	found
count	1	0	shorter
count	1	1	longer
stub	stays	longer	stub
stub	0	0	itself
stub	0	1	stub
stub	1	0	itself
stub	1	1	itself
`;
