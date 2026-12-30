import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { architectureDiagramSchema } from "@work-intelligence/schema";
import { z } from "zod";
import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";
import { COMPLETENESS_RESOURCE_URI, completenessResource } from "./completeness-windows.js";
import { QUOTED_TEXT } from "./contracts.js";

export interface AgentToolContractOperation {
  name: string;
  dispatcherName: string;
  title: string;
  description: string;
  inputShape: z.ZodObject["shape"];
  /** Original full runtime schema, including refinements and transforms not expressible in JSON Schema. */
  schema: z.ZodType;
  validationNotes?: readonly string[];
  annotations: ToolAnnotations;
}

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
/** @internal test-only */
export const TOOL_CONTRACT_RESOURCE_URI = "work-intelligence://agent/tool-contracts";
export const TOOL_CONTRACT_OPERATION_URI_TEMPLATE = `${TOOL_CONTRACT_RESOURCE_URI}/{operation}`;

const AGENT_RESOURCES = [
  {
    name: "work-intelligence-skill",
    uri: "work-intelligence://agent/work-intelligence/SKILL.md",
    title: "Work Intelligence agent skill",
    description:
      "Core instructions for every session: project opt-in and privacy, start of work, finalization, and links to the on-demand flow guides.",
    path: ".agents/skills/work-intelligence/SKILL.md",
  },
  {
    name: "work-intelligence-reading-records",
    uri: "work-intelligence://agent/work-intelligence/references/reading-records.md",
    title: "Reading records, context, and recall",
    description:
      "Partial Session reads, context omissions and supplements, recall ranking and confidence, and Knowledge search matches.",
    path: ".agents/skills/work-intelligence/references/reading-records.md",
  },
  {
    name: "work-intelligence-diagrams",
    uri: "work-intelligence://agent/work-intelligence/references/diagrams.md",
    title: "Session diagrams",
    description: "When and how to attach a validated architecture v1 diagram to a Session.",
    path: ".agents/skills/work-intelligence/references/diagrams.md",
  },
  {
    name: "work-intelligence-private-content",
    uri: "work-intelligence://agent/work-intelligence/references/private-content.md",
    title: "Private content in an existing Session",
    description:
      "Which writes hide a <private> block, how to select one against writeRevision, and what a refusal means.",
    path: ".agents/skills/work-intelligence/references/private-content.md",
  },
  {
    name: "work-intelligence-repair-and-backfill",
    uri: "work-intelligence://agent/work-intelligence/references/repair-and-backfill.md",
    title: "Repair and backfill Sessions",
    description: "Correcting a saved Session in place, records saved at task start, and metadata backfill.",
    path: ".agents/skills/work-intelligence/references/repair-and-backfill.md",
  },
  {
    name: "work-intelligence-outstanding-cleanup",
    uri: "work-intelligence://agent/work-intelligence/references/outstanding-cleanup.md",
    title: "Outstanding item cleanup",
    description: (language: DisplayLanguage) =>
      `Reviewing a Web-created ${QUOTED_TEXT.cleanupRequest[language]()} request through evidence-linked proposals.`,
    path: ".agents/skills/work-intelligence/references/outstanding-cleanup.md",
  },
  {
    name: "work-intelligence-agent-review",
    uri: "work-intelligence://agent/work-intelligence/references/agent-review.md",
    title: "Agent review",
    description: "Reviewing a user-opened Agent review request through evidence-based verdicts.",
    path: ".agents/skills/work-intelligence/references/agent-review.md",
  },
  {
    name: "work-intelligence-synthesis",
    uri: "work-intelligence://agent/work-intelligence/references/synthesis.md",
    title: "Report synthesis and writing",
    description: "Report synthesis: the report written by work, grouping by period, and the source rules.",
    path: ".agents/skills/work-intelligence/references/synthesis.md",
  },
  {
    name: "work-intelligence-knowledge",
    uri: "work-intelligence://agent/work-intelligence/references/knowledge.md",
    title: "Knowledge workflows",
    description: "Knowledge candidates, standing Knowledge pages, and recording Knowledge.",
    path: ".agents/skills/work-intelligence/references/knowledge.md",
  },
  {
    name: "work-record-and-report-format",
    uri: "work-intelligence://agent/work-record-and-report-format.md",
    title: "Work record and report format",
    description:
      "Canonical field definitions, evidence rules, reporting granularity, and examples referenced by the Work Intelligence skill.",
    path: "docs/work-record-and-report-format.md",
  },
  {
    name: "worklog-report-writing",
    uri: "work-intelligence://agent/worklog-report-writing/SKILL.md",
    title: "Work report writing",
    description: "Outcome-first bilingual writing with source and status fidelity.",
    path: ".agents/skills/worklog-report-writing/SKILL.md",
  },
  {
    name: "worklog-report-writing-en",
    uri: "work-intelligence://agent/worklog-report-writing/references/en.md",
    title: "Clear English work reports",
    description: "STE-inspired English writing, without a compliance claim.",
    path: ".agents/skills/worklog-report-writing/references/en.md",
  },
  {
    name: "worklog-report-writing-zh",
    uri: "work-intelligence://agent/worklog-report-writing/references/zh-TW.md",
    title: "Clear Traditional Chinese work reports",
    description: "Plain Traditional Chinese with stable technical terms.",
    path: ".agents/skills/worklog-report-writing/references/zh-TW.md",
  },
] as const;

function requiredInputKeys(schema: z.ZodType): string[] {
  const collect = (node: Record<string, unknown>): Array<{ properties: string[]; required: Set<string> }> => {
    const branches = (node.anyOf ?? node.oneOf) as Array<Record<string, unknown>> | undefined;
    if (branches) return branches.flatMap(collect);
    return [
      {
        properties: Object.keys((node.properties as Record<string, unknown> | undefined) ?? {}),
        required: new Set((node.required as string[] | undefined) ?? []),
      },
    ];
  };
  const branches = collect(toJsonSchema(schema) as Record<string, unknown>);
  const keys = [...new Set(branches.flatMap((branch) => branch.properties))];
  // A key is required only when every branch of a union requires it.
  return keys.filter((key) => branches.every((branch) => branch.required.has(key)));
}

/** The one statement of the completeness rule an Agent reads; per-window actions are in the completeness resource. */
const COMPLETENESS_RULE = `Completeness: a non-skipped result, or list in it, without completeness is complete. nextCursor, in any state: send the same query with it as cursor (that list's next page alone) until there is none; a page may be short or empty. unresumable: records left unread, so finding none is not proof. pending: read again later (newer_version: after an App update; skipped: never). session_paths pending, or in alsoPending: Knowledge without possiblyStale may be outdated. Per window: ${COMPLETENESS_RESOURCE_URI}.`;

/** The one statement of the read aliases; no contract advertises one. */
const ALIAS_RULE = "Reads: projectRoot or projectId, and q or query.";

function buildToolContractIndex(operations: readonly AgentToolContractOperation[]): string {
  const dispatchers = [...new Set(operations.map((operation) => operation.dispatcherName))];
  return [
    "# Work Intelligence MCP operation index",
    "",
    `Line: operation: required keys, under its dispatcher. Optional keys: ${TOOL_CONTRACT_RESOURCE_URI}/<operation>, read before its first call.`,
    "",
    COMPLETENESS_RULE,
    "",
    ALIAS_RULE,
    ...dispatchers.flatMap((dispatcher) => [
      "",
      `## ${dispatcher}`,
      "",
      ...operations
        .filter((operation) => operation.dispatcherName === dispatcher)
        .map((operation) => {
          const required = requiredInputKeys(operation.schema);
          return required.length > 0 ? `- ${operation.name}: ${required.join(", ")}` : `- ${operation.name}`;
        }),
    ]),
  ].join("\n");
}

function buildOperationContract(operation: AgentToolContractOperation): string {
  return [
    "## " + operation.name,
    "",
    "Dispatcher: " + operation.dispatcherName,
    "Title: " + operation.title,
    "Annotations: " + JSON.stringify(operation.annotations),
    "",
    "Use and limits: " + operation.description,
    "",
    "Input schema (JSON Schema; unknown keys are rejected; custom refinements may not appear here):",
    "```json",
    JSON.stringify(toJsonSchema(operation.schema)),
    "```",
    ...(operation.validationNotes?.length
      ? [
          "",
          "Validation rules not fully expressible in JSON Schema:",
          ...operation.validationNotes.map((note) => "- " + note),
        ]
      : []),
  ].join("\n");
}

/**
 * Keep the advertised contract aligned with the schema's accepted input in Zod 4. What every reader knows without it is
 * left out: a refusal of unknown keys (the line above the schema says it of every object), the type of a value already
 * listed, of an array with its items or of a nested object with its properties, the widest integer, and that a key is a
 * string.
 */
function toJsonSchema(schema: z.ZodType): unknown {
  const { $schema: _dialect, ...jsonSchema } = z.toJSONSchema(schema, {
    target: "draft-7",
    io: "input",
    unrepresentable: "any",
    override: ({ zodSchema, jsonSchema, path }) => {
      if (jsonSchema.additionalProperties === false) delete jsonSchema.additionalProperties;
      const listed = jsonSchema.enum || jsonSchema.const !== undefined;
      if (listed || jsonSchema.items || (jsonSchema.properties && path.length > 0)) delete jsonSchema.type;
      if (jsonSchema.maximum === Number.MAX_SAFE_INTEGER) delete jsonSchema.maximum;
      if (zodSchema instanceof z.ZodRecord) delete jsonSchema.propertyNames;
      if (
        zodSchema instanceof z.ZodString &&
        zodSchema._zod.def.checks?.some((check) => (check._zod.def as { format?: string }).format === "datetime")
      ) {
        delete jsonSchema.pattern;
      }
    },
  }) as Record<string, unknown>;
  return jsonSchema;
}

export function registerAgentResources(server: McpServer, language: DisplayLanguage): void {
  server.registerResource(
    "completeness",
    COMPLETENESS_RESOURCE_URI,
    {
      title: "Completeness windows",
      mimeType: "text/markdown",
      description: "For a partial completeness with unresumable: what each window left unread and what to do.",
    },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: completenessResource() }] }),
  );
  server.registerResource(
    "architecture-diagram-v1",
    "work-intelligence://agent/architecture-diagram-v1",
    {
      title: "Architecture diagram version 1",
      mimeType: "text/markdown",
      description: "Bounded JSON source format, reference validation, and author-defined paths; no executable HTML.",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: [
            "# Architecture diagram v1",
            "Send kind=architecture, formatVersion=1, source=JSON.stringify(data). New writes require explicit kind and version; historical Mermaid is read/import-only. Architecture source is limited to 100,000 characters, 200 nodes, 500 edges, 40 flat groups and 20 author-defined paths.",
            "Ids must be unique per collection and must not use credential prefixes sk- or xox[abprs]-. Every group and endpoint reference must exist. Path edgeIds must exist and connect in order; paths describe authored intent, not observed execution. Source paths are project-relative metadata only and never authorize file access. Unknown fields and unsupported versions are rejected. Labels/descriptions are escaped plain text, not HTML.",
            "```json",
            JSON.stringify(toJsonSchema(architectureDiagramSchema)),
            "```",
          ].join("\n"),
        },
      ],
    }),
  );
  for (const resource of AGENT_RESOURCES) {
    server.registerResource(
      resource.name,
      resource.uri,
      {
        title: resource.title,
        description: typeof resource.description === "function" ? resource.description(language) : resource.description,
        mimeType: "text/markdown",
      },
      async (uri) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: readFileSync(resolve(REPOSITORY_ROOT, resource.path), "utf8"),
          },
        ],
      }),
    );
  }
}

export function registerToolContractsResource(
  server: McpServer,
  operations: readonly AgentToolContractOperation[],
): void {
  // Converting every schema to JSON Schema costs tens of milliseconds, so it waits for a read of these resources.
  const byName = new Map(operations.map((operation) => [operation.name, operation]));
  const operationNames = [...byName.keys()];

  server.registerResource(
    "tool-contracts",
    TOOL_CONTRACT_RESOURCE_URI,
    {
      title: "Work Intelligence operation index",
      description:
        "Operation ids with titles; read an operation's full contract at tool-contracts/<operation> before first use.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: "text/markdown", text: buildToolContractIndex(operations) }],
    }),
  );

  server.registerResource(
    "tool-contract",
    new ResourceTemplate(TOOL_CONTRACT_OPERATION_URI_TEMPLATE, {
      list: undefined,
      complete: {
        operation: (value) => operationNames.filter((name) => name.startsWith(value)),
      },
    }),
    {
      title: "Work Intelligence operation contract",
      description: "One operation's dispatcher, annotations, behavior, JSON input schema, and validation rules.",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const operation = variables.operation;
      const contract = typeof operation === "string" ? byName.get(operation) : undefined;
      if (!contract) throw new Error("Unknown Work Intelligence operation contract.");
      return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: buildOperationContract(contract) }] };
    },
  );
}
