import AskChat from '@/components/AskChat';
import { askLangChain } from '@/services/langchain';

export default function AskLangChain() {
  return (
    <AskChat
      title='Ask (LangChain)'
      subtitle='Same documents, answered by a LangChain retrieval chain.'
      ask={askLangChain}
    />
  );
}
