export class UnknownNotifierError extends Error {
  constructor(kind: string) {
    super(`no notifier kind named ${kind}`);

    this.name = 'UnknownNotifierError';
  }
}
