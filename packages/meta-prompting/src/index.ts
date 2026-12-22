export {
  buildSectionPrompt,
  type SectionPromptInput,
} from "./section-prompts.js";

export {
  type CodebaseGrounding,
  type GroundedSymbol,
} from "./codebase-grounding-block.js";

export {
  buildClarificationPrompt,
  type ClarificationPromptInput,
  type GeneratedQuestion,
} from "./clarification-prompts.js";

export {
  buildJiraPrompt,
  type JiraPromptInput,
} from "./jira-prompts.js";

export {
  buildGitHistoryPrompt,
  type GitHistoryPromptInput,
} from "./git-history-prompts.js";

// The one path of prompt data lives in @prd-gen/core, so the judges of @prd-gen/verification share it.
export { promptData } from "@prd-gen/core";
