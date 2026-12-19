import { FileText, Folder, Image, Music } from 'lucide-react';
import type { Material } from '../../domain/types';

export function materialIcon(item: Material) {
  const ext = item.name.split('.').pop()?.toLowerCase();
  if (item.kind === 'folder') return <Folder />;
  if (['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'].includes(ext ?? '')) return <Image />;
  if (['webm', 'mp3', 'wav', 'm4a', 'ogg', 'mp4'].includes(ext ?? '')) return <Music />;
  return <FileText />;
}

export function isWordFile(name: string) {
  return /\.docx?$/i.test(name);
}

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}
