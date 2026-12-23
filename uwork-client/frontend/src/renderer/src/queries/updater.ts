import { useQuery } from "@tanstack/react-query";
import { deviceKey } from "./keys";

export const UPDATER_STATUS_KEY = deviceKey("updater-status");

export function useUpdaterStatus() {
  return useQuery({ queryKey: UPDATER_STATUS_KEY, queryFn: () => window.uwork.updater.status() });
}
