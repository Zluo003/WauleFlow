const knownFileExtensionPattern = /\.(png|jpe?g|webp|gif|avif|bmp|svg|ico|tiff?|heic|heif|mp4|webm|mov|mkv|avi|m4v|wmv|flv|mp3|wav|ogg|m4a|aac|flac|opus|pcm|txt|md|json|csv|xml|yaml|yml|pdf|docx?|xlsx?|pptx?|zip|tar|gz|7z|glb|gltf|obj|fbx|bin)$/i;

export function splitAssetFilename(filename: string): { baseName: string; extension: string } {
  const trimmed = filename.trim();
  const match = trimmed.match(knownFileExtensionPattern);
  if (!match) return { baseName: trimmed, extension: "" };
  const extension = match[0];
  const baseName = trimmed.slice(0, -extension.length);
  return baseName ? { baseName, extension } : { baseName: trimmed, extension: "" };
}

export function composeAssetFilename(displayName: string, extension: string): string {
  const cleanName = displayName.trim();
  if (!cleanName) return "";
  const cleanExt = extension.startsWith(".") ? extension : (extension ? `.${extension}` : "");
  if (!cleanExt) return cleanName;
  if (cleanName.toLocaleLowerCase().endsWith(cleanExt.toLocaleLowerCase())) return cleanName;
  return `${cleanName}${cleanExt}`;
}

export function formatAssetDisplayName(filename: string, explicitDisplayName?: string): string {
  const explicit = explicitDisplayName?.trim();
  if (explicit) {
    const { extension } = splitAssetFilename(filename);
    if (extension && explicit.toLocaleLowerCase().endsWith(extension.toLocaleLowerCase())) {
      const stripped = explicit.slice(0, -extension.length).trim();
      if (stripped) return stripped;
    }
    return explicit;
  }
  return splitAssetFilename(filename).baseName || filename;
}
