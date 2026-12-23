import { createHash } from "node:crypto";
import { MAX_RESPONSE_CHARS } from "@prd-gen/orchestration";
import type { TextPage } from "../../text-page.js";
import type { CapturedResponse } from "../captured-tools.js";

/**
 * A reply over the budget, read as a host reads it: get_pipeline_state called
 * with `args` and then with each page's next_offset until it is null.
 *
 * postcondition: the text of the pages joined, checked against its digest,
 *                its JSON value, and how many pages it took. Every response
 *                was within the budget and named the same text.
 */
export async function readText(
  get: (args: Record<string, unknown>) => Promise<CapturedResponse>, args: Record<string, unknown>,
): Promise<{ text: string; value: unknown; pages: number }> {
  let text = "";
  let pages = 0;
  let digest: string | undefined;
  for (let offset: number | null | undefined = args.text_offset as number | undefined; offset !== null;) {
    const response = await get({ ...args, ...offset === undefined ? {} : { text_offset: offset } });
    const wire = response.content[0]!.text;
    if (response.isError) throw new Error(wire);
    if (wire.length > MAX_RESPONSE_CHARS) throw new Error(`a page of ${wire.length} characters`);
    const page = JSON.parse(wire) as TextPage;
    if (page.__page.final_chars !== wire.length || page.__page.offset !== text.length) throw new Error("the page misstates itself");
    digest ??= page.__page.text_sha256;
    if (page.__page.text_sha256 !== digest) throw new Error("the text changed between two pages");
    text += page.text;
    pages += 1;
    offset = page.__page.next_offset;
  }
  if (createHash("sha256").update(text).digest("hex") !== digest) throw new Error("the pages do not join to the text");
  return { text, value: JSON.parse(text), pages };
}
