import AssistantChat from '@/components/AssistantChat';
import { langchainAssistantApi } from '@/services/assistant';

/** The same assistant, with the tool loop written in LangChain. */
export default function AssistantLangChain() {
  return (
    <AssistantChat
      title='Assistant (LangChain)'
      description={
        <>
          The same assistant, built with LangChain: same tools, roles and approvals, with the model
          calls and tool loop written using LangChain&apos;s ChatAnthropic and tools.
        </>
      }
      api={langchainAssistantApi}
    />
  );
}
