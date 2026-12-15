import type { DatabaseSync } from "node:sqlite";

export declare const TEMPLATE_COMPLETED_AT: string;
export declare const KNOWLEDGE_IN_DOUBT_CREATED_AT: string;
export function backdateKnowledgeCreation(database: DatabaseSync, id: string): void;
export declare const SCALE_SEED: number;
export declare function sectionsCheckedAtSave(databasePath: string, pageId: string): void;
export declare function copier(
  database: DatabaseSync,
  table: string,
  template: Record<string, any>,
  overrides?: Record<string, unknown>,
): (change: Record<string, unknown>) => void;
export declare function templateRow(database: DatabaseSync, sql: string, ...parameters: any[]): Record<string, any>;
export declare function generateScaleDatabase(options: {
  tier: string;
  directory: string;
  repositoryRoot: string;
  log?: (message: string) => void;
}): Promise<{ store: any; databasePath: string; spec: any; refs: any; stats: Record<string, number> }>;
