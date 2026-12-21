export function validateBuild(_root: string) {
  if (process.argv.includes("--host")) throw Error("Community is local only.");
}

export function stageExtras(_root: string, _tools: string, _stage: string): string[] { return []; }
