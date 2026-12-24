/**
 * The room of the drafter who revises a refused section, measured on the
 * action its retry sends: exact, so that no revision that opens overflows
 * once its first draft is paid for.
 */
import { describe, expect, it, vi } from "vitest";
import { SectionStatusSchema, step, type PipelineState } from "../index.js";
import { revisionRefusal } from "../handlers/define-findings.js";
import { sectionDraft, sectionStrategy } from "../handlers/section-generation/section-draft.js";
import { routeBatch } from "../plan-routing.js";
import { revisionOverrun, reviewChars, sectionOverrun, sectionShare } from "../section-share.js";
import { scopeReviewChars } from "../semantic-review.js";
import { MODEL_ACTION_MAX_CHARS } from "../types/state/bounded-io.js";
import { mostThat, planning, refused, revising, TOO_LONG } from "./planning-share-fixture.js";

// Each case computes in this process and waits for nothing outside it: a clock cannot end one, and would only say how
// fast the host is. The longest looks for the most lines that fit, and measures whole model actions for each try.
vi.setConfig({ testTimeout: 0 });

const FR_LINE = "- FR-001: Map entries add their keys.";
describe("the room of the drafter of a revision", () => {
  const texts = { requirements: "- FR-001: Map entries add their keys.", acceptance_criteria: "- AC-001: a truthy entry adds its key (FR-001)." };
  /** A run that has just opened a revision, for one finding on `section`, its criteria if none is named, whose reason has `size` characters. */
  const opened = (size: number, section: keyof typeof texts = "acceptance_criteria"): PipelineState => {
    const subject = section === "requirements" ? "FR-001" : "AC-001";
    const state = revising(texts.requirements, [{
      subject, text: "The key is added.", claims: [subject], spans: [{ section, span: texts[section] }],
      verdicts: [{ reviewer: "genius:borges", verdict: "FAIL", reason: "r".repeat(size) }],
    }]);
    return { ...state, sections: state.sections.map((section) => {
      const text = texts[section.section_type as keyof typeof texts];
      return { ...section, status: "pending", content: text, revises: text };
    }) };
  };
  const most = MODEL_ACTION_MAX_CHARS - revisionOverrun(opened(MODEL_ACTION_MAX_CHARS));

  it("is measured on the draft a retry sends, with its findings and what it is told of them: exact, one character more does not fit", () => {
    expect(most).toBeGreaterThan(20_000);
    expect(revisionOverrun(opened(most))).toBe(0);
    expect(revisionOverrun(opened(most + 1))).toBe(1);
    // The requirements drafted again as they were, and the criteria once with the refused text: the draft asked for again
    // is one whole model action. It is measured with a share of five digits, the longest there is, and may be told a shorter one.
    const state = opened(most);
    const [requirements, criteria] = state.sections;
    const asked = step({ state: { ...state, sections: [{ ...requirements!, status: "passed" }, criteria!] } });
    if (asked.action.kind !== "spawn_subagents") throw new Error(`Expected a draft, got ${asked.action.kind}`);
    const [{ invocation_id, model_route }] = asked.action.invocations as [typeof asked.action.invocations[number]];
    const { action } = step({ state: asked.state, dispatched: asked.action, result: { kind: "subagent_batch_result", batch_id: asked.action.batch_id,
      responses: [{ invocation_id, raw_text: texts.acceptance_criteria, model_receipt: { ...model_route!, session_id: "revision-0" } }] } });
    expect(action).toMatchObject({ kind: "spawn_subagents", batch_id: "section_generate_acceptance_criteria" });
    expect(JSON.stringify(action)).toContain('these items of \\\\\\"refused\\\\\\" must change or go: 1');
    expect(JSON.stringify(action).length).toBeLessThanOrEqual(MODEL_ACTION_MAX_CHARS);
  });

  it("takes the whole action of a retry told all it can be, to the character", () => {
    const state = opened(most);
    const criteria = { ...state.sections[1]!, status: "generating" as const, attempt: 1, strategy_assignment: sectionStrategy(state, state.sections[1]!) };
    const action = sectionDraft({ ...state, sections: [{ ...state.sections[0]!, status: "passed" }, criteria] }, criteria, {
      recall_summary: "", review_share: MODEL_ACTION_MAX_CHARS, prior_violations: [
        '[define_revision] these items of "refused" must change or go: 1', TOO_LONG,
        "[define_projection] acceptance AC-001 text: The definition states nothing in prose. acceptance AC-001 requirement_ids: names no requirement; end the criterion with a reference, e.g. (FR-001) or (NFR-001) " +
          "These requirements have no acceptance criterion: FR-001. Each identifier opens one definition: a line or a table row that starts with an identifier defines it again.",
        "[unseen_character] TEXT_UNSEEN_CHARACTER: acceptance_criteria U+000D, AC-001 U+10FFFF. Write plain text: no invisible character, no tab, " +
          "no carriage return alone, and no emoji presentation selector U+FE0F after an emoji.",
        "[dependency_targets_defined] 1 dependency target(s) are defined nowhere in the document: FR-900000000",
        '[testable_acceptance_criteria] 1 acceptance criterion(s) state how a person feels, which no test can observe: AC-001 ("love")',
      ] });
    expect(JSON.stringify(routeBatch(action, state.planning_request!)).length).toBe(MODEL_ACTION_MAX_CHARS);
  });

  it("keeps the room of all a retry can be told of the items it revises: the fullest revision, its draft breaking every rule at once", () => {
    const COUNT = 30;
    const lines = (line: (n: string) => string) => Array.from({ length: COUNT }, (_, n) => line(String(n + 1).padStart(3, "0")));
    const criteria = lines((n) => `- AC-${n}: the entry adds its key (FR-${n}).`);
    const contents = {
      requirements: lines((n) => `- FR-${n}: Map entries add their keys.`).join("\n"), acceptance_criteria: criteria.join("\n"),
      testing: "Replay each criterion.", performance_requirements: "None is stated.",
    };
    const span = (text: string) => ({ section: "acceptance_criteria" as const, span: text });
    /** The criteria under revision, their requirements drafted again, for one finding on the first criterion whose reason has `size` characters. */
    const full = (size: number): PipelineState => ({
      ...planning(),
      sections: Object.entries(contents).map(([section_type, content]) => SectionStatusSchema.parse({
        section_type, status: section_type === "requirements" ? "passed" : "pending", attempt: 1, violation_count: 0, content, revises: content,
      })),
      define_revision: { rounds: [{ reviewed_sha256: "a".repeat(64), frozen: criteria.slice(1).map(span), findings: [{
        subject: "AC-001", text: "The key is added.", claims: ["AC-001"], spans: [span(criteria[0]!)],
        verdicts: [{ reviewer: "genius:borges", verdict: "FAIL", reason: "r".repeat(size) }],
      }] }] },
    });
    const room = MODEL_ACTION_MAX_CHARS - revisionOverrun(full(MODEL_ACTION_MAX_CHARS));
    expect(revisionOverrun(full(room))).toBe(0);
    // Every requirement is named to that retry: the section that holds them is told it may be as long as it was, no longer.
    expect(sectionShare(full(room), "requirements")).toBe(reviewChars(contents.requirements));
    const asked = step({ state: full(room) });
    if (asked.action.kind !== "spawn_subagents") throw new Error(`Expected a draft, got ${asked.action.kind}`);
    const [{ invocation_id, model_route }] = asked.action.invocations as [typeof asked.action.invocations[number]];
    // The refused criterion as it was, the next one emptied, the others an unseen character and what no document may state, a carriage
    // return, and prose that makes it too long.
    const raw_text = [criteria[0], criteria[1]!.replace(/:.*/, ":"),
      ...criteria.slice(2).map((line, n) => line.replace(/:.*/, `: x\u{10FFFF}, so that readers love it; depends on FR-${900_000_000 + n}.`)),
      "\r" + "a".repeat(60_000)].join("\n");
    const { action } = step({ state: asked.state, dispatched: asked.action, result: { kind: "subagent_batch_result", batch_id: asked.action.batch_id,
      responses: [{ invocation_id, raw_text, model_receipt: { ...model_route!, session_id: "revision-0" } }] } });
    const retry = JSON.stringify(action);
    expect(action).toMatchObject({ kind: "spawn_subagents", batch_id: "section_generate_acceptance_criteria" });
    for (const rule of ["must stay verbatim: 1, 2, ", "must change or go: 1", "[review_share]", "states nothing in prose", "names no requirement", "have no acceptance criterion",
      "28 dependency target(s) are defined nowhere", "28 acceptance criterion(s) state how a person feels",
      "acceptance_criteria U+000D, AC-003 U+10FFFF, AC-004 U+10FFFF and 26 more. "]) expect(retry).toContain(rule);
    // All that is left is what the kept criterion spares, its identifier and its requirement's, a share of fewer digits, and each
    // criterion counted as emptied, where one that holds the character is not.
    expect(retry.length).toBeLessThanOrEqual(MODEL_ACTION_MAX_CHARS);
    expect(retry.length).toBeGreaterThan(MODEL_ACTION_MAX_CHARS - 80 - COUNT * "AC-001, ".length);
  });

  it("asks a section nothing of the drafter who revises one before it", () => {
    // As many requirements as fit fill the action of the one who would revise them, not that of the criteria's.
    const lines = (count: number) => Array.from({ length: count }, (_, n) => `- FR-${String(n + 1).padStart(3, "0")}: it adds the key.`).join("\n");
    const count = mostThat((n) => sectionOverrun(planning(), "requirements", lines(n)) === 0);
    expect(sectionShare(planning(lines(count)), "acceptance_criteria")).toBeGreaterThan(1_000);
  });

  it("refuses the revision by name, with its excess, at the first character too many", () => {
    expect(revisionRefusal(opened(most))).toBeUndefined();
    expect(revisionRefusal(opened(most + 1))).toBe("define_revision: the findings of this review, their answers and the text to revise take " +
      `1 characters more than the ${MODEL_ACTION_MAX_CHARS} of one model action, so no revision was drafted`);
  });

  it("counts the draft of the first section, the only one that reads a finding on it", () => {
    const fits = MODEL_ACTION_MAX_CHARS - revisionOverrun(opened(MODEL_ACTION_MAX_CHARS, "requirements"));
    expect(fits).toBeGreaterThan(20_000);
    expect([0, 1].map((more) => revisionOverrun(opened(fits + more, "requirements")))).toEqual([0, 1]);
  });

  it("is a sixth for each section of two when nothing is drafted, measured with one character of each", () => {
    // The criteria's drafter reads the requirements, its own text three times, its findings and what a repair adds.
    const state = planning();
    const blank = { ...state.sections[1]!, status: "generating" as const, attempt: 1, revises: "", strategy_assignment: sectionStrategy(state, state.sections[1]!) };
    const action = sectionDraft({
      ...state, define_revision: { rounds: [{ reviewed_sha256: "", findings: [], frozen: [] }] },
      sections: [{ ...state.sections[0]!, status: "passed", content: "" }, blank],
    }, blank, { recall_summary: "", prior_violations: [TOO_LONG], review_share: MODEL_ACTION_MAX_CHARS });
    const room = MODEL_ACTION_MAX_CHARS - JSON.stringify(routeBatch(action, state.planning_request!)).length;
    expect(sectionShare(state, "requirements")).toBe(room - 5 * Math.floor(room / 6));
  });

  /** The run whose criteria are assigned no strategy: their drafter reads less. */
  const withoutStrategies = (state: PipelineState): PipelineState => {
    const [requirements, criteria] = state.sections;
    const none = { ...sectionStrategy(state, criteria!), required: [], optional: [], forbidden: [] };
    return { ...state, sections: [requirements!, { ...criteria!, strategy_assignment: none }] };
  };

  it("counts the strategies a section was assigned", () => {
    const state = planning();
    expect(sectionShare(withoutStrategies(state), "requirements")).toBeGreaterThan(sectionShare(state, "requirements")!);
  });

  it("counts a draft by what its own text costs the one who would revise it, past the share it was told", () => {
    const state = planning(FR_LINE);
    const lines = (count: number) => Array.from({ length: count }, (_, n) => `- AC-${String(n + 1).padStart(3, "0")}: it adds the key (FR-001).`).join("\n");
    const over = (text: string) => sectionOverrun(state, "acceptance_criteria", text);
    const most = mostThat((count) => over(lines(count)) === 0);
    const share = sectionShare(state, "acceptance_criteria")!;
    expect(reviewChars(lines(most))).toBeGreaterThan(share);
    // Each criterion is read as refused, and as a span under its number, named by a retry: prose of the same length is read once.
    expect(over("a".repeat(2 * reviewChars(lines(most))))).toBe(0);
    // What it is told to lose is less than what it is over by in the action that repeats it.
    const longer = lines(most + 40);
    expect(over(longer)).toBeGreaterThan(0);
    expect(over(longer)).toBeLessThan(reviewChars(longer) - reviewChars(lines(most)) + 100);
    // The review that accepts such a draft whole, and refuses the requirement, opens a revision that fits.
    const accepted = { ...refused(state), sections: [state.sections[0]!, { ...state.sections[1]!, status: "passed" as const, content: lines(most) }]
      .map((section) => ({ ...section, status: "pending" as const, revises: section.content })) };
    accepted.define_revision!.rounds[0]!.frozen.push(...lines(most).split("\n").map((span) => ({ section: "acceptance_criteria" as const, span })));
    expect(revisionOverrun(accepted)).toBe(0);
  });

  it("tells a section it may be as long as the text it revises, when a claim as long as its share would not fit", () => {
    // Many lines, each a claim of its own: together they take more than a third of the judges' room.
    const line = (n: number) => `- AC-${String(n + 1).padStart(3, "0")}: it adds the key number ${n} (FR-001).`;
    const long = Array.from({ length: Math.ceil(MODEL_ACTION_MAX_CHARS / 3 / line(0).length) }, (_, n) => line(n)).join("\n");
    const state = refused(planning(FR_LINE));
    const again = { ...state, sections: [state.sections[0]!, { ...state.sections[1]!, revises: long }] };
    expect(sectionOverrun(again, "acceptance_criteria", long)).toBe(0);
    expect(sectionShare(state, "acceptance_criteria")).toBeLessThan(reviewChars(long));
    expect(sectionShare(again, "acceptance_criteria")).toBe(reviewChars(long));
  });

  it("leaves the scope review its room when the operator's answers fill it before the judges' own", () => {
    // Without strategies, the drafter of the criteria reads less than the scope review: all a retry may be told of them included.
    const answered = withoutStrategies(planning(FR_LINE));
    const turns = Array.from({ length: 48 }, (_, n) => ({
      round: n + 1, question: "q".repeat(600), answer: "a".repeat(600), asked_at: answered.started_at, answered_at: answered.started_at,
    }));
    const state = refused({ ...answered, clarifications: turns });
    const size = mostThat((count) => sectionOverrun(state, "acceptance_criteria", "a".repeat(count)) === 0);
    const drafted = (length: number): PipelineState => ({
      ...state, sections: [state.sections[0]!, { ...state.sections[1]!, status: "passed", content: "a".repeat(length) }],
    });
    expect(scopeReviewChars(drafted(size))).toBe(MODEL_ACTION_MAX_CHARS);
    // No drafter needs as much: only the review of the revision says that one character more does not fit.
    const revised = (length: number) => ({ ...state, sections: drafted(length).sections.map((section) => ({ ...section, status: "pending" as const, revises: section.content })) });
    expect([0, 1].map((more) => revisionOverrun(revised(size + more)))).toEqual([0, 1]);
  });

  it("leaves the section before it what the draft after it does not take, and tells it so", () => {
    const state = opened(most);
    const share = sectionShare(state, "requirements")!;
    const more = "a".repeat(share - reviewChars(texts.requirements));
    expect(share).toBeLessThan(1_000);
    expect(sectionOverrun(state, "requirements", texts.requirements + more)).toBe(0);
    expect(sectionOverrun(state, "requirements", texts.requirements + more + "a")).toBe(1);
  });
});
