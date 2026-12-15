export declare function compressTimestamps(text: string): string;
export declare function resultHash(value: unknown, placeholders?: Array<[string, string]>): string;
export declare function fixtureHash(directory: string, placeholders?: Array<[string, string]>): string;
export declare function seedDatabaseId(file: string, name: string): void;
export declare function databaseFiles(directory: string): string[];
