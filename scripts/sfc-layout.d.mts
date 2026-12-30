export declare const SECTIONS: readonly string[];
export declare function layoutProblems(source: string): string[];
export declare function fixLayout(source: string): string;
export declare function undefinedVariables(files: readonly { path: string; source: string }[]): string[];
