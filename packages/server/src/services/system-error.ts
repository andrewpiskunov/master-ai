export class SystemError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
