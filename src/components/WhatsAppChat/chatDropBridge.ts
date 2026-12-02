export type ChatDropBridge = {
  acceptTransfer: (dataTransfer: DataTransfer) => void
  clearPending: () => void
}

export function dragHasPayload(types: readonly string[]): boolean {
  return types.includes('Files')
    || types.includes('application/x-moz-file')
    || types.includes('mediafile')
}

export function firstDroppedAudio(files: FileList | null | undefined): File | null {
  const file = files?.item(0) ?? null
  if (!file || !file.type.toLowerCase().startsWith('audio/')) return null
  return file
}
