import {
  FileText,
  File,
  FileSpreadsheet,
  Presentation,
  Folder,
  Image,
  Music,
  FileType,
} from 'lucide-react';
import type { Material } from '../../domain/types';

export function materialIcon(item: Material) {
  const ext = item.name.split('.').pop()?.toLowerCase();
  if (item.kind === 'folder') return <Folder data-format="folder" />;
  if (isWordFile(item.name)) return <FileText data-format="word" />;
  if (ext === 'pdf') return <FileType data-format="pdf" />;
  if (/\.(xlsx?|csv)$/i.test(item.name)) return <FileSpreadsheet data-format="sheet" />;
  if (/\.pptx?$/i.test(item.name)) return <Presentation data-format="slides" />;
  if (['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'].includes(ext ?? ''))
    return <Image data-format="image" />;
  if (['webm', 'mp3', 'wav', 'm4a', 'ogg', 'mp4'].includes(ext ?? ''))
    return <Music data-format="media" />;
  return <File />;
}

export function isWordFile(name: string) {
  return /\.docx?$/i.test(name);
}

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}
