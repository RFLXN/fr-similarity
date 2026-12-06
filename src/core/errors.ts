// Core modules report failures as codes; the UI turns them into text (errors.* in the i18n catalogs).

export type ErrorCode = "sitesUnavailable" | "refMissing" | "fetchFailed";

export class AppError extends Error {
  constructor(readonly code: ErrorCode) {
    super(code);
    this.name = "AppError";
  }
}
