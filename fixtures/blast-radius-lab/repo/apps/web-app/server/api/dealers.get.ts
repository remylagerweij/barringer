import { MAX_DEALERS_PER_PAGE } from "@lab/contracts"

export default function handleGetDealers() {
  return { dealers: [], limit: MAX_DEALERS_PER_PAGE }
}
