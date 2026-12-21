export const repairChecks = {
  safety: "Safety and physical condition checked",
  function: "Main function tested",
  controls: "Controls and connections checked",
};
export function requiredChecks(kind:string) {
  return kind === "equipment" ? (["safety","function","controls"] as const) : (["safety","function"] as const);
}
