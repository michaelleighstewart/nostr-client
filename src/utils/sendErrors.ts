import { InboxUnreachableError, MessageTooLongError } from './privateMessages';

/** What to tell someone whose message didn't send. */
export function explainSendError(error: unknown): string {
  if (error instanceof MessageTooLongError) return 'That message is too long. Try sending it in parts.';
  if (error instanceof InboxUnreachableError) return "Their private inbox isn't responding. You can send it the older way from your conversation with them.";
  return 'Failed to send message. Please try again.';
}
