import type { DatabaseSync } from "node:sqlite";

export declare const TEMPLATE_COMPLETED_AT: string;
export declare const KNOWLEDGE_IN_DOUBT_CREATED_AT: string;
export function backdateKnowledgeCreation(database: DatabaseSync, id: string): void;
