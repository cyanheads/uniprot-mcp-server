# uniprot-mcp-server - Directory Structure

Generated on: 2026-12-13 21:20:32

```text
uniprot-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   ├── 0.4.x/
│   ├── 0.5.x/
│   └── template.md
├── docs/
│   ├── design.md
│   └── idea.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── prune-musl-packages.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── uniprot-guide/
│       ├── references/
│       │   └── query-syntax.md
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── prompts/
│   │   │   └── definitions/
│   │   │       └── uniprot-protein-dossier.prompt.ts
│   │   ├── resources/
│   │   │   └── definitions/
│   │   │       ├── uniprot-entry.resource.ts
│   │   │       └── uniprot-taxonomy.resource.ts
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── uniprot-get-entry.tool.ts
│   │       │   ├── uniprot-get-proteome.tool.ts
│   │       │   ├── uniprot-get-sequence.tool.ts
│   │       │   ├── uniprot-get-taxonomy.tool.ts
│   │       │   ├── uniprot-map-ids.tool.ts
│   │       │   └── uniprot-search-proteins.tool.ts
│   │       ├── input-limits.ts
│   │       ├── protein-annotations.ts
│   │       ├── protein-format.ts
│   │       ├── protein-hit.ts
│   │       └── release-enrichment.ts
│   ├── services/
│   │   └── uniprot/
│   │       ├── proteome-query.ts
│   │       ├── query-cursor.ts
│   │       ├── release-log.ts
│   │       ├── residue-coverage.ts
│   │       ├── return-fields.ts
│   │       ├── search-fields.ts
│   │       ├── taxon-status.ts
│   │       ├── types.ts
│   │       └── uniprot-service.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── fixtures/
│   │   ├── biophysicochemical.json
│   │   ├── descendant-proteomes.json
│   │   ├── entry-audit.json
│   │   ├── evidence-forms.json
│   │   ├── feature-evidence.json
│   │   ├── feature-locations.json
│   │   ├── idmapping-fields.json
│   │   ├── markdown-shaped-text.json
│   │   ├── p00533-mutagenesis.json
│   │   ├── p00533-sections.json
│   │   ├── p00918-xrefs.json
│   │   ├── p04637-sections.json
│   │   ├── p07477-default.json
│   │   ├── physiological-directions.json
│   │   ├── qualified-comments.json
│   │   ├── residue-coverage.json
│   │   └── section-rows.json
│   ├── prompts/
│   │   └── uniprot-protein-dossier.prompt.test.ts
│   ├── resources/
│   │   ├── uniprot-entry.resource.test.ts
│   │   └── uniprot-taxonomy.resource.test.ts
│   ├── services/
│   │   ├── bundle-agent-docs.test.ts
│   │   ├── query-cursor.test.ts
│   │   ├── residue-coverage.test.ts
│   │   ├── return-fields.test.ts
│   │   ├── taxon-status.test.ts
│   │   ├── taxonomy-deadline.test.ts
│   │   ├── types.test.ts
│   │   ├── uniprot-mapping.test.ts
│   │   ├── uniprot-releases.test.ts
│   │   └── uniprot-service.test.ts
│   ├── tools/
│   │   ├── input-limits.test.ts
│   │   ├── protein-format.test.ts
│   │   ├── search-hits.test.ts
│   │   ├── uniprot-get-entry.tool.test.ts
│   │   ├── uniprot-get-proteome.tool.test.ts
│   │   ├── uniprot-get-sequence.tool.test.ts
│   │   ├── uniprot-get-taxonomy.tool.test.ts
│   │   ├── uniprot-map-ids.tool.test.ts
│   │   └── uniprot-search-proteins.tool.test.ts
│   ├── helpers.ts
│   ├── markdown-read-back.ts
│   ├── markdown-shaped.ts
│   └── release-headers.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CITATION.cff
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
