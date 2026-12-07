export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly retryable?: boolean,
  ) {
    super(code);
    this.name = "HttpError";
  }
}
