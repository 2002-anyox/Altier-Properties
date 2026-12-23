import { useRef, useState } from 'react'
import { Download, FileText, Trash2, Upload } from 'lucide-react'
import { Button, Card, CardHeader, EmptyState, Field, IconButton, Input, Modal, Select } from './ui'
import { ConfirmDelete } from './forms/ConfirmDelete.js'
import { useSave } from './forms/useSave.js'
import { api } from '../lib/api.js'
import { useStore } from '../lib/store.js'
import { mediumDate } from '../lib/format.js'
import { DOCUMENT_CATEGORY_LABEL } from '../lib/labels.js'
import { DOCUMENT_CATEGORIES, MAX_FILE_BYTES, type DocumentCategory, type PropertyDocument } from '../lib/types.js'

const ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,.heic,.doc,.docx'

/** Files kept with a property or a client: add one, open one, remove one. */
export function Documents({ owner, id, documents, canEdit }: {
  owner: 'properties' | 'clients'; id: string; documents: PropertyDocument[]; canEdit: boolean
}) {
  const { save, toast } = useStore()
  const { busy, run } = useSave()
  const picker = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [name, setName] = useState('')
  const [category, setCategory] = useState<DocumentCategory>('lease')
  const [removing, setRemoving] = useState<PropertyDocument | null>(null)

  const choose = (picked: File | undefined) => {
    if (picker.current) picker.current.value = ''
    if (!picked) return
    if (picked.size > MAX_FILE_BYTES) {
      toast({ title: 'That file is too large', body: 'The most is 4 MB. Scan it at a lower quality, or photograph it instead.', tone: 'critical' })
      return
    }
    setFile(picked)
    setName(picked.name.replace(/\.[^.]+$/, ''))
    setCategory(owner === 'clients' ? 'id' : 'lease')
  }
  const upload = async () => {
    if (await run(() => api.addDocument(owner, id, file!, name.trim(), category), { title: 'Document added', body: name.trim() })) setFile(null)
  }

  return (
    <Card>
      <CardHeader
        title="Documents"
        subtitle={documents.length ? `${documents.length} on file` : undefined}
        action={canEdit ? (
          <Button size="sm" variant="secondary" icon={<Upload size={14} />} onClick={() => picker.current?.click()}>Add document</Button>
        ) : undefined}
      />
      <input ref={picker} type="file" accept={ACCEPT} className="hidden" aria-label="Choose a document" onChange={(e) => choose(e.target.files?.[0])} />
      {documents.length === 0 ? (
        <EmptyState
          icon={<FileText size={22} />} title="No documents yet"
          body={canEdit ? 'Keep signed agreements, identity documents and inspections here. PDF, Word or a photo, up to 4 MB each.' : 'Nothing has been added.'}
        />
      ) : (
        <ul className="divide-y divide-[rgb(var(--c-border))]">
          {documents.map((d) => (
            <li key={d.id} className="flex items-center gap-3 px-5 py-3 sm:px-6">
              <FileText size={17} className="shrink-0 text-ink-muted" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium text-ink">{d.name}</span>
                <span className="block text-[12px] text-ink-muted">
                  {DOCUMENT_CATEGORY_LABEL[d.category]} · {mediumDate(d.uploadedAt.slice(0, 10))}{d.sizeKb ? ` · ${d.sizeKb >= 1024 ? `${(d.sizeKb / 1024).toFixed(1)} MB` : `${d.sizeKb} KB`}` : ''}
                </span>
              </span>
              {d.hasFile ? (
                <a
                  href={api.documentUrl(d.id)} download aria-label={`Download ${d.name}`}
                  className="flex h-11 w-11 items-center justify-center rounded-xl text-ink-secondary hover:bg-surface-inset hover:text-ink sm:h-9 sm:w-9"
                >
                  <Download size={16} aria-hidden />
                </a>
              ) : <span className="text-[12px] text-ink-muted">No file attached</span>}
              {canEdit && <IconButton label={`Delete ${d.name}`} onClick={() => setRemoving(d)}><Trash2 size={15} /></IconButton>}
            </li>
          ))}
        </ul>
      )}

      <Modal
        open={!!file} onClose={() => setFile(null)} title="Add a document" subtitle={file?.name}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setFile(null)}>Cancel</Button>
            <Button variant="primary" disabled={busy || !name.trim()} onClick={() => { void upload() }}>{busy ? 'Uploading…' : 'Add document'}</Button>
          </>
        )}
      >
        <div className="grid gap-4">
          <Field label="Name" id="doc-name"><Input id="doc-name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Kind" id="doc-kind">
            <Select id="doc-kind" value={category} onChange={(e) => setCategory(e.target.value as DocumentCategory)}>
              {DOCUMENT_CATEGORIES.map((c) => <option key={c} value={c}>{DOCUMENT_CATEGORY_LABEL[c]}</option>)}
            </Select>
          </Field>
        </div>
      </Modal>
      <ConfirmDelete
        open={!!removing} onClose={() => setRemoving(null)} title="Delete this document?"
        subject={`${removing?.name ?? ''} will be removed from the file.`}
        onConfirm={() => save(() => api.deleteDocument(removing!.id), { title: 'Document deleted' })}
      />
    </Card>
  )
}
