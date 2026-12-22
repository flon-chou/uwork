export function errorNameOf(error: unknown): string {
  if (error instanceof Error && /^[A-Za-z0-9_.$-]{1,64}$/.test(error.name)) {
    return error.name;
  }
  return "UnknownError";
}
