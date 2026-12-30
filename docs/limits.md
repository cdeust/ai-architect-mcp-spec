# What Spec does not do

## What the verifier does not see

The verifier reports whether the input satisfies its implemented rules. A report with no violations establishes structural conformance. Factual accuracy and implementation behavior require their own evidence. [Rule implementation](../packages/validation/src/hard-output-rules/)

- **A contradiction told in other words.** Two requirements disagree, for the rule, when their wording is the same and a quantity with a unit differs: 15 minutes against 60 minutes. The same conflict written as two different sentences passes. [Rule](../packages/validation/src/hard-output-rules/rules/contradictory-requirement-rules.ts)
- **A vague word it does not know, or one beside a number.** Vague words come from a list, in English and French. Any number in the requirement is read as its bound, whether or not it belongs to the word. [Rule](../packages/validation/src/hard-output-rules/rules/measurable-requirement-rules.ts)
- **A requirement without a criterion, when it is not in a table.** This check reads the requirements from the rows of a Markdown table; in a list, it finds none and says nothing. [Rule](../packages/validation/src/hard-output-rules/rules/coverage-rules.ts)
- **Whether a criterion's test exists or passes.** It looks for the criterion's number in the testing section of the document, and runs no test.
- **Your code, unless you name its symbols.** Without `known_symbols` no reference is checked, and with it an unknown one is advice that changes no score. [Symbol check](../packages/mcp-server/src/symbol-check.ts)

## What the full workflow asks for

- Its companion plugins must be installed, and the host pays for the model calls. [What to install](install.md#companion-ecosystem)
- Judges are models, and can be wrong. [What the assurance case does not claim](ASSURANCE-CASE.md#what-this-case-does-not-claim)
- A hosted Define can cite a path that does not exist. [Hosted Define](planning-protocol.md#hosted-define-after-an-intent-merge)

## What has not been shown

The open items, and what each run with real models left out, are under [the pipeline](capabilities.md#the-pipeline).
