import { useRef, useState } from 'react'
import { metaWhatsAppApi } from '../../services/metaWhatsAppApi'
import type { MetaMediaPickerItem, MetaMediaType } from '../../types/meta-whatsapp'
import { isSafePreviewUrl } from './metaTemplateDetailsModel'

export type HeaderKind = 'none' | 'text' | 'image' | 'video' | 'document'

export type TemplateSample = {
  assetId: string
  filename: string
  previewUrl: string | null
  local: boolean
}

const ACCEPT = {
  image: { mime: ['image/jpeg', 'image/png'], label: 'JPEG ou PNG até 5 MB', max: 5 * 1024 * 1024 },
  video: { mime: ['video/mp4'], label: 'MP4 até 16 MB', max: 16 * 1024 * 1024 },
  document: { mime: ['application/pdf'], label: 'PDF até 25 MB no envio local', max: 30 * 1024 * 1024 },
} as const

function kindToMedia(kind: Exclude<HeaderKind, 'none' | 'text'>): MetaMediaType {
  if (kind === 'image') return 'IMAGE'
  if (kind === 'video') return 'VIDEO'
  return 'DOCUMENT'
}

export function MetaTemplateSampleField({
  companyId,
  kind,
  sample,
  disabled,
  onSample,
  onLocalPreview,
}: {
  companyId: string
  kind: Exclude<HeaderKind, 'none' | 'text'>
  sample: TemplateSample | null
  disabled: boolean
  onSample: (sample: TemplateSample | null) => void
  onLocalPreview: (url: string | null) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [library, setLibrary] = useState<MetaMediaPickerItem[] | null>(null)
  const rule = ACCEPT[kind]

  function clearSample() {
    onLocalPreview(null)
    onSample(null)
    setNotice(null)
    if (inputRef.current) inputRef.current.value = ''
  }

  async function uploadLocal(file: File) {
    if (!(rule.mime as readonly string[]).includes(file.type)) {
      setNotice(`Use ${rule.label}.`)
      return
    }
    if (file.size > rule.max) {
      setNotice(`O arquivo passa do limite (${rule.label}).`)
      return
    }
    setBusy(true)
    setNotice(null)
    try {
      const { mediaLibraryApi } = await import('../../services/mediaLibraryApi')
      const { uploadLibraryMedia } = await import('../../services/libraryMediaUpload')
      const folders = await mediaLibraryApi.getCompanyFolders(companyId)
      const folder = folders.find((item) => item.name === 'Templates') ?? folders[0]
      if (!folder?.id) {
        setNotice('Não há pasta na biblioteca para receber o arquivo.')
        return
      }
      const uploaded = await uploadLibraryMedia(file, companyId, folder.id)
      if (!uploaded.ok) {
        setNotice(uploaded.error)
        return
      }
      const preview = URL.createObjectURL(file)
      onLocalPreview(preview)
      onSample({
        assetId: uploaded.data.id,
        filename: file.name,
        previewUrl: preview,
        local: true,
      })
    } catch {
      setNotice('Não foi possível enviar o arquivo para a biblioteca.')
    } finally {
      setBusy(false)
    }
  }

  async function openLibrary() {
    setBusy(true)
    setNotice(null)
    try {
      const result = await metaWhatsAppApi.getMediaPicker(companyId, kindToMedia(kind))
      setLibrary(result.items.filter((item) => item.source === 'company_media_library' && item.picker_id.startsWith('cml:')))
    } catch {
      setNotice('Não foi possível listar a biblioteca.')
    } finally {
      setBusy(false)
    }
  }

  function chooseLibrary(item: MetaMediaPickerItem) {
    const assetId = item.picker_id.slice(4)
    onLocalPreview(null)
    onSample({
      assetId,
      filename: item.filename,
      previewUrl: isSafePreviewUrl(item.preview_url) ? item.preview_url : null,
      local: false,
    })
    setLibrary(null)
  }

  return (
    <div className="space-y-2">
      <p className="text-xs text-slate-500">
        Arquivo de exemplo para a aprovação da Meta ({rule.label}). No disparo, o arquivo é escolhido de novo.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => inputRef.current?.click()}
          className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg disabled:opacity-50"
        >
          {sample ? 'Substituir arquivo' : 'Enviar arquivo'}
        </button>
        <button
          type="button"
          disabled={disabled || busy}
          onClick={openLibrary}
          className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg disabled:opacity-50"
        >
          Biblioteca
        </button>
        {sample ? (
          <button
            type="button"
            disabled={disabled || busy}
            onClick={clearSample}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg disabled:opacity-50"
          >
            Remover
          </button>
        ) : null}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept={rule.mime.join(',')}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void uploadLocal(file)
        }}
      />
      {sample ? <p className="text-sm text-slate-800">Arquivo selecionado: {sample.filename}</p> : null}
      {library ? (
        <ul className="max-h-40 overflow-y-auto border border-slate-200 rounded-lg divide-y">
          {library.length === 0 ? <li className="px-3 py-2 text-xs text-slate-500">Nenhum arquivo deste tipo na biblioteca.</li> : null}
          {library.map((item) => (
            <li key={item.picker_id}>
              <button
                type="button"
                className="w-full px-3 py-2 text-left text-sm text-slate-800 hover:bg-slate-50"
                onClick={() => chooseLibrary(item)}
              >
                {item.filename}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {notice ? <p className="text-xs text-red-700">{notice}</p> : null}
    </div>
  )
}
