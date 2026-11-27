import { useQuery } from "@tanstack/react-query";
import { deviceKey } from "./keys";

export function useUpdaterStatus() {
  return useQuery({ queryKey: deviceKey("updater-status"), queryFn: () => window.uwork.updater.status() });
}
