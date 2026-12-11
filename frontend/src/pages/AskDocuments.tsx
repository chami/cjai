import AskChat from '@/components/AskChat';
import { askDocuments } from '@/services/documents';

export default function AskDocuments() {
  return (
    <AskChat
      title='Ask Documents'
      subtitle='Ask questions about your uploaded documents.'
      ask={askDocuments}
    />
  );
}
