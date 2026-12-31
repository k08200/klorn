/** Bills clearly higher than the user's own last ones (`GET /api/bills`), newest first. */
export interface KeptBillWire {
  id: string;
  emailId: string;
  /** Klorn still has the bill's mail, so it can be opened. */
  mailHere: boolean;
  sender: string;
  /**
   * ISO 4217, of both amounts. The three are left out together on Free under the new
   * plans (PLANS_V2_ENABLED), which only says that the bill went up.
   */
  currency?: string;
  amount?: number;
  /** The bill before it. */
  previous?: number;
  /** That one came last month; otherwise it is "last time". */
  lastMonth: boolean;
}

export interface KeptBillsResponse {
  bills: KeptBillWire[];
}
