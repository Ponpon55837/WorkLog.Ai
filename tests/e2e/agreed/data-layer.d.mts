/** The titles the agreed file gives its records, to find the product's own ones by. */
export type AgreedNames = Record<string, unknown>;
/** The product's answers, in the shapes of the agreed file's own data. */
export type ProductValues = Record<string, unknown>;
export function productValues(urls: (screen: string) => string, known: AgreedNames): Promise<ProductValues>;
