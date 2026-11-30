export class ClientError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.code = code
    this.details = details
  }
}

export function errorEnvelope(error) {
  if (!(error instanceof ClientError)) {
    return { error: { code: 'CLIENT_ERROR', message: 'The client could not complete the operation.' } }
  }
  return { error: { code: error.code, message: error.message, ...error.details } }
}
