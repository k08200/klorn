export interface CustomerReply {
  emailId: string;
  threadKey: string;
  from: string;
  subject: string;
  reason: string;
  deadline: string;
  dueAt: string;
  overdue: boolean;
}

export interface CustomerRepliesResponse {
  replies: CustomerReply[];
  gmailCheckIncomplete: boolean;
  nextCursor: string | null;
}
