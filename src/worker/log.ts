/**
 * Notes in the log that something unexpected went wrong. It never writes what an error says, because
 * that can hold a name, an address or an email. The kind of error and the place in the code are enough to find it.
 */
export function logProblem(what: string, err: unknown) {
  const { name, stack } = err instanceof Error ? err : { name: typeof err, stack: undefined };
  const places = (stack ?? "").split("\n").filter((l) => /^\s+at /.test(l)).slice(0, 5);
  console.error([`${what}: ${name}`, ...places].join("\n"));
}
