import AssistantChat from '@/components/AssistantChat';
import { approveAction, chatWithAssistant, rejectAction } from '@/services/assistant';

/** The assistant with the hand-written tool loop (Anthropic SDK). */
export default function Assistant() {
  return (
    <AssistantChat
      title='Assistant'
      description={
        <>
          Ask about your people&apos;s assessments. Claude picks tools to look up participants,
          scores, reports and data, and only ever sees your organisation.
        </>
      }
      api={{ chat: chatWithAssistant, approve: approveAction, reject: rejectAction }}
    />
  );
}
