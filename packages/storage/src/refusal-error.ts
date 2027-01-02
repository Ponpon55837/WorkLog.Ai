type RefusalCode = "invalid_input" | "conflict" | "stored_value_too_large";

export class RefusalError extends Error {
  public constructor(
    public readonly code: RefusalCode,
    message?: string,
  ) {
    super(message);
    this.name = "RefusalError";
  }

  public describe(_language: "zh-TW" | "en-US"): string {
    return this.message;
  }
}
