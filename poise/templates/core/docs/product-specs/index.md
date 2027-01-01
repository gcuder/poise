# Product Specs

Feature specifications — written before implementation, updated if scope
changes, never deleted after release. Set `status: deprecated` instead, and
name the spec that replaces it in `superseded_by`.

Each spec answers:
- What problem does this solve?
- What does the API / interface look like?
- What are the acceptance criteria?
- What is explicitly out of scope?

Agents read specs to understand intent before implementing. If there is
no spec for the feature you're about to build, write one first: copy
`template.md`, fill in the frontmatter (`type: Product Spec`), and run
`make docs-index`.

<!-- okf:listing -->
