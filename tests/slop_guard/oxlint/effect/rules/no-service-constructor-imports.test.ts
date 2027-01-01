import { RuleTester } from "oxlint/plugins-dev";

import { noServiceConstructorImportsRule } from "../../../../../poise/templates/slop_guard/oxlint/effect/rules/no-service-constructor-imports.ts";

new RuleTester().run(
	"no-service-constructor-imports",
	noServiceConstructorImportsRule,
	{
		valid: [
			{
				filename: "src/issue-service.test.ts",
				code: 'import { makeIssueService } from "../../../../../poise/templates/slop_guard/oxlint/effect/rules/issue-service.ts";',
			},
			{
				filename: "src/issue-service.spec.tsx",
				code: 'import { makeIssueService } from "../issue-service.ts";',
			},
			{
				filename: "src/runtime.ts",
				code: 'import { makeExecutionMemo } from "alchemy/Runtime/ExecutionMemo";',
			},
			{
				filename: "src/runtime.ts",
				code: 'import { issueServiceLayer } from "../../../../../poise/templates/slop_guard/oxlint/effect/rules/issue-service.ts";\nWorkspaceName.make("name");',
			},
			{
				filename: "src/runtime.ts",
				code: 'import { makeissueService } from "../../../../../poise/templates/slop_guard/oxlint/effect/rules/issue-service.ts";',
			},
		],
		invalid: [
			{
				filename: "src/runtime.ts",
				code: 'import { makeIssueService } from "../../../../../poise/templates/slop_guard/oxlint/effect/rules/issue-service.ts";',
				errors: [
					{
						messageId: "serviceConstructorImport",
						data: { name: "makeIssueService" },
					},
				],
				output: null,
			},
			{
				filename: "src/runtime.ts",
				code: 'import { makeIssueService as createIssueService } from "../issue-service.ts";',
				errors: [
					{
						messageId: "serviceConstructorImport",
						data: { name: "makeIssueService" },
					},
				],
				output: null,
			},
		],
	},
);
