type LibraryDropPayload = {
  preview_url: string
  file_type?: string
  original_filename: string
  mime_type?: string
}

export async function fileFromLibraryPayload(raw: string): Promise<File> {
  const mediaFile = JSON.parse(raw) as LibraryDropPayload
  const isLocalEndpoint = mediaFile.preview_url.startsWith('/api/')
  const response = mediaFile.file_type === 'image' && !isLocalEndpoint
    ? await fetch(`/api/proxy-image?url=${encodeURIComponent(mediaFile.preview_url)}`)
    : await fetch(mediaFile.preview_url)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const blob = await response.blob()
  return new File([blob], mediaFile.original_filename, { type: mediaFile.mime_type })
}
