import { useQuery } from "@tanstack/react-query";
import { deviceKey } from "./keys";

export function useMigrationHint() {
  return useQuery({ queryKey: deviceKey("migration-hint"), queryFn: () => window.uwork.migration.hint() });
}
