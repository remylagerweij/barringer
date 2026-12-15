import { getDealerPageLimit } from "../services/dealerService"
export function getDealersRoute() {
  return { limit: getDealerPageLimit() }
}
