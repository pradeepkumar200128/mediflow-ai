import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Database,
  FileText,
  RefreshCw,
  Search,
  Upload,
} from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { EmptyState, PageHeader } from '@/components/ui/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { DocumentCategory } from '@/types/mediflow';

export const KnowledgeBasePage: React.FC = () => {
  const { documents, uploadKnowledgeDoc, reindexKnowledgeDoc, operatorProfile } = useApp();
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'All' | DocumentCategory>('All');
  const [uploadOpen, setUploadOpen] = useState(false);

  const [uploadForm, setUploadForm] = useState({
    title: '',
    fileName: '',
    fileType: 'PDF' as 'PDF' | 'DOCX',
    fileSize: '1.2 MB',
    category: 'Preparation Instructions' as DocumentCategory,
    department: 'Cardiology',
    documentStatus: 'Published' as 'Published' | 'Draft',
  });

  const filteredDocs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return documents.filter((d) => {
      const matchesCat = categoryFilter === 'All' || d.category === categoryFilter;
      const matchesQ =
        !q ||
        d.title.toLowerCase().includes(q) ||
        d.fileName.toLowerCase().includes(q) ||
        d.department.toLowerCase().includes(q);
      return matchesCat && matchesQ;
    });
  }, [documents, search, categoryFilter]);

  const totalChunks = useMemo(
    () => documents.reduce((acc, d) => acc + d.chunkCount, 0),
    [documents]
  );

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const isDocx = file.name.toLowerCase().endsWith('.docx');
    const sizeKb = Math.max(1, Math.round(file.size / 1024));
    setUploadForm((prev) => ({
      ...prev,
      fileName: file.name,
      title: prev.title || file.name.replace(/\.(pdf|docx)$/i, '').replace(/[_-]+/g, ' '),
      fileType: isDocx ? 'DOCX' : 'PDF',
      fileSize: sizeKb > 1024 ? `${(sizeKb / 1024).toFixed(1)} MB` : `${sizeKb} KB`,
    }));
  };

  const handleUploadSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadForm.title.trim()) return;
    uploadKnowledgeDoc({
      title: uploadForm.title.trim(),
      fileName:
        uploadForm.fileName.trim() ||
        `${uploadForm.title.trim().toLowerCase().replace(/\s+/g, '_')}.${uploadForm.fileType.toLowerCase()}`,
      fileType: uploadForm.fileType,
      fileSize: uploadForm.fileSize,
      category: uploadForm.category,
      department: uploadForm.department,
      documentStatus: uploadForm.documentStatus,
      updatedBy: operatorProfile.name,
    });
    setUploadOpen(false);
    setUploadForm({
      title: '',
      fileName: '',
      fileType: 'PDF',
      fileSize: '1.2 MB',
      category: 'Preparation Instructions',
      department: 'Cardiology',
      documentStatus: 'Published',
    });
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Hospital Knowledge Base (RAG)"
        subtitle="Manage verified PDF and DOCX hospital policies, doctor profiles, preparation protocols, and FAQs."
        actions={
          <button
            type="button"
            onClick={() => setUploadOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#142C45] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#203D58]"
          >
            <Upload className="h-4 w-4" />
            Upload PDF / DOCX
          </button>
        }
      />

      {/* RAG Summary Metrics */}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="surface-card rounded-xl p-4">
          <div className="flex items-center justify-between text-xs text-ink-secondary">
            <span>Managed Knowledge Documents</span>
            <BookOpen className="h-4 w-4 text-[#159D98]" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-ink-primary">
            {documents.length}
          </p>
          <p className="mt-1 text-[11px] text-ink-secondary">
            {documents.filter((d) => d.documentStatus === 'Published').length} active in reception RAG
          </p>
        </div>

        <div className="surface-card rounded-xl p-4">
          <div className="flex items-center justify-between text-xs text-ink-secondary">
            <span>Semantic Vector Chunks</span>
            <Database className="h-4 w-4 text-[#159D98]" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-ink-primary tabular-nums-clinical">
            {totalChunks}
          </p>
          <p className="mt-1 text-[11px] text-ink-secondary">pgvector cosine index · 1536 dims</p>
        </div>

        <div className="surface-card rounded-xl p-4">
          <div className="flex items-center justify-between text-xs text-ink-secondary">
            <span>Indexing Pipeline</span>
            <CheckCircle2 className="h-4 w-4 text-[#159D98]" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-ink-primary">
            {documents.some((d) => d.indexingStatus === 'Indexing') ? 'Syncing' : '100% Indexed'}
          </p>
          <p className="mt-1 text-[11px] text-ink-secondary">Strict citation grounding enabled</p>
        </div>
      </div>

      {/* Filters */}
      <div className="surface-card flex flex-col gap-3 rounded-xl p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search policies, filenames, or departments..."
            className="h-9 w-full rounded-lg border border-line bg-canvas pl-9 pr-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              'All',
              'Department Policy',
              'Doctor Information',
              'Preparation Instructions',
              'Hospital FAQ',
            ] as const
          ).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                categoryFilter === cat
                  ? 'border-[#142C45] bg-[#142C45] text-white dark:border-[#159D98] dark:bg-[#159D98]'
                  : 'border-line bg-canvas text-ink-secondary hover:text-ink-primary'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* Documents Table */}
      <div className="surface-card overflow-hidden rounded-xl">
        {filteredDocs.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={FileText}
              title="No documents found"
              description="Upload a hospital PDF or DOCX document to index it for MediFlow AI."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line bg-canvas-subtle/60 text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
                <tr>
                  <th className="px-4 py-3">Document</th>
                  <th className="px-4 py-3">Category &amp; Dept</th>
                  <th className="px-4 py-3">Doc Status</th>
                  <th className="px-4 py-3">RAG Indexing</th>
                  <th className="px-4 py-3">Last Updated</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredDocs.map((doc) => (
                  <tr key={doc.id} className="hover:bg-canvas-subtle/30">
                    <td className="px-4 py-3.5">
                      <p className="font-bold text-ink-primary">{doc.title}</p>
                      <p className="mt-0.5 font-mono text-[11px] text-ink-secondary">
                        {doc.fileName} · {doc.fileType} · {doc.fileSize}
                      </p>
                    </td>
                    <td className="px-4 py-3.5">
                      <p className="font-semibold text-ink-primary">{doc.category}</p>
                      <p className="text-[11px] text-ink-secondary">{doc.department}</p>
                    </td>
                    <td className="px-4 py-3.5">
                      <Badge variant={doc.documentStatus === 'Published' ? 'navy' : 'neutral'}>
                        {doc.documentStatus}
                      </Badge>
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-2">
                        <Badge
                          variant={
                            doc.indexingStatus === 'Indexed'
                              ? 'teal'
                              : doc.indexingStatus === 'Indexing'
                              ? 'amber'
                              : 'emergency'
                          }
                          dot
                        >
                          {doc.indexingStatus}
                        </Badge>
                        <span className="font-mono text-[11px] text-ink-secondary">
                          {doc.chunkCount} chunks
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <p className="text-ink-primary">{doc.lastUpdated}</p>
                      <p className="text-[11px] text-ink-secondary">{doc.updatedBy}</p>
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <button
                        type="button"
                        onClick={() => reindexKnowledgeDoc(doc.id)}
                        disabled={doc.indexingStatus === 'Indexing'}
                        className="inline-flex items-center gap-1.5 rounded-md border border-line bg-canvas-surface px-2.5 py-1.5 text-[11px] font-semibold text-ink-primary transition-colors hover:bg-canvas-subtle disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${
                            doc.indexingStatus === 'Indexing' ? 'animate-spin' : ''
                          }`}
                        />
                        Re-Index
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Upload Modal */}
      <Modal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        title="Upload Knowledge Base Document"
        subtitle="Supported formats: PDF and DOCX. Documents are chunked and embedded for the hospital RAG engine."
      >
        <form onSubmit={handleUploadSubmit} className="space-y-4 text-xs">
          <div className="rounded-xl border border-dashed border-line-strong bg-canvas-subtle/40 p-4 text-center">
            <input
              type="file"
              accept=".pdf,.docx"
              onChange={handleFileChange}
              className="mx-auto block text-xs text-ink-secondary file:mr-3 file:rounded-lg file:border-0 file:bg-[#142C45] file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white"
            />
            <p className="mt-2 text-[11px] text-ink-secondary">
              Select a local PDF/DOCX file or enter document metadata below to simulate RAG ingestion.
            </p>
          </div>

          <div>
            <label className="block font-semibold text-ink-primary">Document Title *</label>
            <input
              required
              type="text"
              value={uploadForm.title}
              onChange={(e) => setUploadForm({ ...uploadForm, title: e.target.value })}
              placeholder="e.g. Outpatient MRI Contrast Preparation Guide"
              className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block font-semibold text-ink-primary">Category</label>
              <select
                value={uploadForm.category}
                onChange={(e) =>
                  setUploadForm({
                    ...uploadForm,
                    category: e.target.value as DocumentCategory,
                  })
                }
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
              >
                <option>Department Policy</option>
                <option>Doctor Information</option>
                <option>Preparation Instructions</option>
                <option>Hospital FAQ</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-ink-primary">Department</label>
              <select
                value={uploadForm.department}
                onChange={(e) => setUploadForm({ ...uploadForm, department: e.target.value })}
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
              >
                <option>Hospital-Wide</option>
                <option>Cardiology</option>
                <option>Neurology</option>
                <option>Orthopedics &amp; Spine</option>
                <option>Pediatrics</option>
                <option>Pulmonology</option>
                <option>Internal Medicine</option>
              </select>
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              onClick={() => setUploadOpen(false)}
              className="rounded-lg border border-line px-4 py-2 text-xs font-semibold text-ink-primary hover:bg-canvas-subtle"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#159D98] px-4 py-2 text-xs font-semibold text-white hover:bg-[#11837F]"
            >
              <Upload className="h-3.5 w-3.5" />
              Upload &amp; Index
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
