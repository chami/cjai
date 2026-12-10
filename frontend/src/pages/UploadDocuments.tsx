import { deleteDocument, listDocuments, listModels, uploadDocument } from '@/services/documents';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DragEvent, useRef, useState } from 'react';

const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);

export default function UploadDocuments() {
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const docs = useQuery({ queryKey: ['documents'], queryFn: listDocuments, retry: false });
  const models = useQuery({ queryKey: ['embedding-models'], queryFn: listModels, retry: false });
  const [chosen, setChosen] = useState('');
  const model = chosen || models.data?.default || '';
  const refresh = () => qc.invalidateQueries({ queryKey: ['documents'] });

  const upload = useMutation({
    mutationFn: uploadDocument,
    onSuccess: refresh,
    onError: (e: Error, { file }) => setErrors((p) => [...p, `${file.name}: ${e.message}`]),
  });
  const remove = useMutation({ mutationFn: deleteDocument, onSuccess: refresh });

  const handleFiles = (files: FileList | null) => {
    if (!files?.length) return;
    setErrors([]);
    Array.from(files).forEach((f) => upload.mutate({ file: f, model }));
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    handleFiles(e.dataTransfer.files);
  };

  return (
    <main className='mx-auto max-w-4xl p-8'>
      <h1 className='text-2xl font-bold'>Upload Documents</h1>
      <p className='mb-6 text-gray-500'>
        Drop files to upload. Each file is read, split into chunks, embedded and saved to the
        database.
      </p>

      <label className='mb-3 flex items-center gap-2 text-sm text-gray-600'>
        Embedding model
        <select
          aria-label='Embedding model'
          value={model}
          onChange={(e) => setChosen(e.target.value)}
          className='rounded border bg-white px-2 py-1'
        >
          {(['voyage', 'ollama'] as const).map((provider) => {
            const opts = models.data?.models.filter((m) => m.provider === provider) ?? [];
            return opts.length ? (
              <optgroup
                key={provider}
                label={provider === 'voyage' ? 'Voyage AI (hosted)' : 'Ollama (local)'}
              >
                {opts.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </optgroup>
            ) : null;
          })}
          {models.data && !models.data.models.some((m) => m.id === models.data.default) && (
            <option value={models.data.default}>{models.data.default}</option>
          )}
        </select>
      </label>
      {models.isError && <p className='mb-3 text-sm text-red-600'>Cannot reach the API.</p>}
      {models.data?.errors.map((e) => (
        <p key={e} className='mb-1 text-xs text-amber-700'>
          {e}
        </p>
      ))}

      <div
        data-testid='dropzone'
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        onClick={() => inputRef.current?.click()}
        className={`flex cursor-pointer flex-col items-center rounded-xl border-2 border-dashed p-12 text-center ${
          dragging ? 'border-blue-500 bg-blue-100' : 'border-blue-300 bg-blue-50'
        }`}
      >
        <div className='mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-blue-500 text-2xl text-white'>
          ↑
        </div>
        <div className='text-lg font-bold'>Drop files here</div>
        <div className='text-sm text-gray-500'>
          PDF, text, Markdown, CSV, JSON, XML or HTML — up to 10 MB each.
        </div>
        <label
          className='mt-3 cursor-pointer text-xs text-gray-500'
          onClick={(e) => e.stopPropagation()}
        >
          Or click to select
          <input
            ref={inputRef}
            type='file'
            multiple
            aria-label='Select files'
            className='sr-only'
            onChange={(e) => {
              handleFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
      </div>

      {upload.isPending && (
        <p className='mt-4 text-sm text-blue-700'>Reading, chunking and embedding…</p>
      )}
      {errors.map((m) => (
        <p key={m} role='alert' className='mt-2 text-sm text-red-600'>
          {m}
        </p>
      ))}

      <h2 className='mb-3 mt-8 text-xs font-semibold uppercase tracking-wider text-gray-500'>
        Your documents
      </h2>
      {docs.isError && <p className='text-sm text-red-600'>Cannot reach the API.</p>}
      {docs.data?.length === 0 && <p className='text-sm text-gray-500'>No documents yet.</p>}
      <ul className='space-y-2'>
        {docs.data?.map((d) => (
          <li
            key={d.id}
            className='flex items-start justify-between rounded-lg border bg-white p-3'
          >
            <div className='min-w-0'>
              <div className='truncate font-medium'>{d.name}</div>
              <div className='text-xs text-gray-500'>
                {kb(d.size)}
                {d.status === 'processed' &&
                  ` · ${d.wordCount.toLocaleString()} words · ${d.chunkCount} chunks (by ${d.chunkStrategy === 'sections' ? 'section' : 'sentence'})`}
                {' · '}
                <span className={d.status === 'processed' ? 'text-green-600' : 'text-red-600'}>
                  {d.status === 'processed' ? 'embedded & saved' : d.status}
                </span>
              </div>
              {d.error && <div className='text-xs text-red-600'>{d.error}</div>}
              {d.preview && (
                <div className='mt-1 line-clamp-2 text-sm text-gray-600'>{d.preview}</div>
              )}
            </div>
            <button
              onClick={() => remove.mutate(d.id)}
              className='ml-4 text-sm text-gray-400 hover:text-red-600'
              aria-label={`Delete ${d.name}`}
            >
              Delete
            </button>
          </li>
        ))}
      </ul>
    </main>
  );
}
