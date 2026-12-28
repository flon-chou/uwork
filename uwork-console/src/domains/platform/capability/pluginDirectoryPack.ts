// 插件目录打包（§7.4：选择目录→前端 JSZip 打包→与直传 zip 同一上传链）。
// 容器根＝所选文件夹；系统杂物在入包前剔除（防 Windows/macOS 目录混入校验噪音）。

import JSZip from 'jszip';

/** 插件 zip 上传上限（与后端 multipart 配置一致；超限在选材阶段即拒）。 */
export const PLUGIN_UPLOAD_MAX_BYTES = 200 * 1024 * 1024;

/** 目录选择打包时剔除的系统杂物文件名。 */
const JUNK_FILE_NAMES = new Set(['.DS_Store', 'Thumbs.db']);

/** 条目是否为应剔除的系统杂物（__MACOSX/ 前缀目录或已知杂物文件名）。 */
export function isJunkEntry(path: string): boolean {
  const normalized = path.split('\\').join('/');
  if (normalized.startsWith('__MACOSX/')) return true;
  const fileName = normalized.split('/').pop() ?? '';
  return JUNK_FILE_NAMES.has(fileName);
}

/**
 * 目录相对路径归一：webkitdirectory 回填的 webkitRelativePath 形如
 * 「所选目录名/子路径」，容器根应为所选目录本身——剥去首段得到 zip 内相对路径；
 * 兜底退回 name（个别浏览器不回填相对路径时以文件名为平铺条目）。
 */
export function entryPathOf(file: File): string {
  const rel = (file as File & {webkitRelativePath?: string}).webkitRelativePath ?? '';
  const segments = rel.split('\\').join('/').split('/').filter(Boolean);
  if (segments.length > 1) {
    return segments.slice(1).join('/');
  }
  return file.name;
}

/**
 * 目录选择 → 标准容器 zip Blob（Agent Plugins 1.1.0 布局：capability.json/plugin.json 根清单、
 * skills/<name>/SKILL.md、mcp.json 等固定位原样保留；剔除系统杂物后按相对路径排序写入，
 * 同目录同内容产物字节稳定）。产物身份由包内 capability.json 决定。
 */
export async function packDirectoryToZip(files: File[]): Promise<{blob: Blob; name: string}> {
  const zip = new JSZip();
  const entries = files
    .map(file => ({file, path: entryPathOf(file)}))
    .filter(entry => !isJunkEntry(entry.path))
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  for (const {file, path} of entries) {
    zip.file(path, file);
  }
  const blob = await zip.generateAsync({type: 'blob', compression: 'DEFLATE'});
  return {blob, name: 'plugin-directory.zip'};
}