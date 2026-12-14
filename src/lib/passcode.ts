/** Shared gate for transform and job routes. An empty server passcode leaves the gate open. */
export function passcodeOk(request: Request): boolean {
  const expected = process.env.MORPH_PASSCODE?.trim();
  if (!expected) return true;
  const provided = request.headers.get("x-morph-passcode")?.trim() ?? "";
  return provided === expected;
}
